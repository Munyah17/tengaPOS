import { FdmsClient } from "./transport.js";
import { signCanonicalString } from "./signer.js";
import { ServerCorrectedClock } from "./clock.js";
import { buildCsr, deviceCommonName } from "./csr.js";
import { receiptQrData } from "./qr.js";
import { amountToCents, centsToAmount } from "./money.js";
import { compareReceiptTaxes, fdmsDate, fdmsDateTime, fiscalDaySigningString, receiptSigningString, toCents, } from "./signing.js";
import { FdmsApiError, } from "./types.js";
/** Thrown by closeDay() when the day holds Red validation errors. */
export class DayNotClosableError extends Error {
    constructor(fiscalDayNo, redErrors) {
        super(`Fiscal day ${fiscalDayNo} has ${redErrors.length} receipt(s) with Red validation errors (` +
            redErrors.map((e) => `global no ${e.receiptGlobalNo}: ${e.code}`).join(", ") +
            `). FDMS will reject a device CloseDay with ReceiptsWithValidationErrors; the day must be closed by ZIMRA.`);
        this.fiscalDayNo = fiscalDayNo;
        this.redErrors = redErrors;
        this.name = "DayNotClosableError";
    }
}
/**
 * Thrown when a receipt is submitted or a day closed while a previous
 * submit is still unresolved: the marker was written, the process died or
 * the network dropped before FDMS answered. Call reconcile() first.
 */
export class PendingSubmitError extends Error {
    constructor(receiptGlobalNo) {
        super(`Receipt global no ${receiptGlobalNo} was submitted but its outcome is unknown. Call reconcile() before issuing another receipt.`);
        this.receiptGlobalNo = receiptGlobalNo;
        this.name = "PendingSubmitError";
    }
}
const KEY_DAY_STATE = "day-state";
const KEY_PENDING = "pending-submit";
const KEY_LAST_GLOBAL = "last-receipt-global-no";
/**
 * High-level fiscal device client. Owns the stateful parts of FDMS everyone
 * gets wrong: receipt counters, the receipt hash chain, fiscal-day counter
 * accumulation and day-close signing.
 *
 * With a Storage, state is persisted before every FDMS call and a restart
 * picks up exactly where it stopped via reconcile(). Without one, persist
 * `getState()` after every receipt and pass it back via `restoreState()`.
 */
export class FiscalDevice {
    constructor(device, deps, options = {}) {
        this.device = device;
        this.options = options;
        this.signer = deps.signer;
        this.storage = deps.storage;
        this.clock =
            deps.clock instanceof ServerCorrectedClock ? deps.clock : new ServerCorrectedClock(deps.clock);
        this.http = new FdmsClient(device, deps.transport, {
            ...options,
            onServerDate: (d, rtt) => {
                this.clock.learn(d, rtt);
                options.onServerDate?.(d, rtt);
            },
        });
    }
    get signatureFormat() {
        return this.options.signatureFormat ?? "der";
    }
    // -- state ---------------------------------------------------------------
    getState() {
        return this.state ? cloneState(this.state) : undefined;
    }
    restoreState(state) {
        this.state = cloneState(state);
    }
    /** Highest receipt global number this device has issued, from storage. */
    async lastIssuedGlobalNo() {
        const raw = await this.storage?.get(KEY_LAST_GLOBAL);
        if (!raw)
            return undefined;
        const v = JSON.parse(raw);
        return v.deviceId === this.device.deviceId ? v.lastReceiptGlobalNo : undefined;
    }
    async persistState() {
        if (!this.storage)
            return;
        if (this.state) {
            await this.storage.set(KEY_DAY_STATE, JSON.stringify({ deviceId: this.device.deviceId, savedAt: new Date().toISOString(), state: this.state }));
            const prev = (await this.lastIssuedGlobalNo()) ?? 0;
            if (this.state.receiptGlobalNo > prev) {
                await this.storage.set(KEY_LAST_GLOBAL, JSON.stringify({ deviceId: this.device.deviceId, lastReceiptGlobalNo: this.state.receiptGlobalNo }));
            }
        }
    }
    async loadPersistedState() {
        if (this.state || !this.storage)
            return;
        const raw = await this.storage.get(KEY_DAY_STATE);
        if (!raw)
            return;
        const p = JSON.parse(raw);
        if (p.deviceId !== this.device.deviceId) {
            throw new Error(`Stored day state belongs to device ${p.deviceId}, not ${this.device.deviceId}`);
        }
        this.state = p.state;
    }
    /** The receipt whose submit is unresolved, if any. */
    async pendingReceipt() {
        const raw = await this.storage?.get(KEY_PENDING);
        return raw ? JSON.parse(raw) : undefined;
    }
    /**
     * Bring a restarted device back to a known state. Loads persisted day
     * state, then settles any pending submit by asking FDMS whether it
     * arrived and resubmitting the identical signed receipt if not. Call it
     * on startup before the first receipt; submitReceipt() and closeDay()
     * refuse to run while a submit is pending.
     *
     * Confirmation uses GetStatus.lastReceiptGlobalNo, which is the number of
     * the receipt with the latest date rather than the highest issued, so
     * after a future-dated receipt (RCPT031) it can under-report and the
     * resubmit path is taken instead; FDMS then answers with a Red RCPT012
     * for the duplicate number.
     */
    async reconcile() {
        await this.loadPersistedState();
        const pending = await this.pendingReceipt();
        if (!pending)
            return { action: "none" };
        const receiptGlobalNo = pending.receipt.receiptGlobalNo;
        const status = await this.getStatus();
        if ((status.lastReceiptGlobalNo ?? 0) >= receiptGlobalNo) {
            await this.commitPrepared(pending, undefined);
            return { action: "confirmed", receiptGlobalNo };
        }
        try {
            const response = await this.http.request("POST", this.http.devicePath("SubmitReceipt"), { receipt: pending.receipt });
            await this.commitPrepared(pending, response);
            return { action: "resubmitted", receiptGlobalNo, response };
        }
        catch (error) {
            if (error instanceof FdmsApiError) {
                await this.storage?.delete(KEY_PENDING);
                return { action: "rejected", receiptGlobalNo, error };
            }
            throw error;
        }
    }
    /**
     * Forget the pending marker without asking FDMS. Only for a caller that
     * has taken ownership of the receipt itself, such as the offline queue
     * moving a receipt into its journal after a network failure.
     */
    async discardPending() {
        await this.storage?.delete(KEY_PENDING);
    }
    // -- basic endpoints -----------------------------------------------------
    async getConfig() {
        this.config = await this.http.request("GET", this.http.devicePath("GetConfig"));
        return this.config;
    }
    async getStatus() {
        return this.http.request("GET", this.http.devicePath("GetStatus"));
    }
    async ping() {
        return this.http.request("POST", this.http.devicePath("Ping"));
    }
    /**
     * Renew the device certificate before expiry (GetConfig's
     * certificateValidTill tells you when). The CSR is signed by `signer`,
     * which defaults to the device's own key, so a hardware key keeps the same
     * key pair across renewals. Persist the returned certificate and reconnect.
     */
    async renewCertificate(signer = this.signer) {
        const csrPem = await buildCsr(signer, deviceCommonName(this.device.serialNumber, this.device.deviceId));
        const res = await this.http.request("POST", this.http.devicePath("IssueCertificate"), {
            certificateRequest: csrPem,
        });
        return { csrPem, certificatePem: res.certificate, operationId: res.operationID };
    }
    // -- fiscal day ----------------------------------------------------------
    /**
     * Open a fiscal day. Receipt global numbers continue from the largest of
     * the server's `lastReceiptGlobalNo`, the highest number in storage, and
     * `opts.lastReceiptGlobalNo`. FDMS reports the number of the receipt with
     * the latest receiptDate, not the highest issued, so after a future-dated
     * receipt it under-reports and the local record wins.
     */
    async openDay(fiscalDayNo, opened, opts = {}) {
        await this.refusePending();
        const status = await this.getStatus();
        // GetStatus has just taught the clock the server offset, so an
        // unspecified open time is server time, not device time.
        opened ?? (opened = this.clock.now());
        if (status.fiscalDayStatus !== "FiscalDayClosed") {
            throw new Error(`Cannot open a fiscal day while status is ${status.fiscalDayStatus}`);
        }
        const res = await this.http.request("POST", this.http.devicePath("OpenDay"), {
            fiscalDayNo: fiscalDayNo ?? null,
            fiscalDayOpened: fdmsDateTime(opened),
        });
        const lastGlobal = Math.max(status.lastReceiptGlobalNo ?? 0, opts.lastReceiptGlobalNo ?? 0, (await this.lastIssuedGlobalNo()) ?? 0);
        this.state = {
            fiscalDayNo: res.fiscalDayNo,
            fiscalDayDate: fdmsDate(opened),
            receiptCounter: 0,
            receiptGlobalNo: lastGlobal,
            previousReceiptHash: undefined,
            counters: [],
        };
        await this.persistState();
        return res;
    }
    /**
     * Sign and submit CloseDay. Refuses up front when the day holds Red
     * validation errors, since FDMS will fail the close anyway; pass
     * `{ force: true }` to submit regardless. Local state is cleared once
     * FDMS accepts the request; the close itself completes asynchronously
     * (poll getStatus() for FiscalDayClosed).
     */
    async closeDay(opts = {}) {
        await this.refusePending();
        const s = this.requireDay();
        if (!opts.force && s.redErrors?.length) {
            throw new DayNotClosableError(s.fiscalDayNo, s.redErrors);
        }
        const canonical = fiscalDaySigningString(this.device.deviceId, s.fiscalDayNo, s.fiscalDayDate, s.counters);
        const signature = await signCanonicalString(this.signer, canonical, this.signatureFormat);
        const body = {
            fiscalDayNo: s.fiscalDayNo,
            fiscalDayCounters: s.counters.filter((c) => toCents(c.fiscalCounterValue) !== 0),
            fiscalDayDeviceSignature: signature,
            receiptCounter: s.receiptCounter,
        };
        const res = await this.http.request("POST", this.http.devicePath("CloseDay"), body);
        // In-memory state is dropped, but the stored copy stays until
        // clearPersistedState(): CloseDay completes asynchronously and a
        // rejected close needs the counters and date for a retry.
        this.state = undefined;
        return res;
    }
    /** Delete the stored day state. Call once GetStatus reports FiscalDayClosed. */
    async clearPersistedState() {
        this.state = undefined;
        await this.storage?.delete(KEY_DAY_STATE);
    }
    // -- receipts ------------------------------------------------------------
    /**
     * Number, hash-chain and sign a receipt against the current state without
     * submitting it or advancing counters. The offline queue uses this to fix
     * the chain at sale time; submitReceipt() uses it and submits in one step.
     */
    async signReceipt(input) {
        const s = this.requireDay();
        const receiptType = input.receiptType ?? "FiscalInvoice";
        const inclusive = input.linesTaxInclusive ?? true;
        let date = input.receiptDate ?? this.clock.now();
        // FDMS rejects a receiptDate that is not strictly greater than the previous
        // receipt's (RCPT030, Red), and the format only resolves to whole seconds —
        // so back-to-back receipts in the same second must be nudged forward.
        // Only auto-generated dates are nudged; an explicit receiptDate is trusted.
        if (input.receiptDate === undefined &&
            s.previousReceiptDate &&
            fdmsDateTime(date) <= s.previousReceiptDate) {
            date = new Date(new Date(s.previousReceiptDate).getTime() + 1000);
        }
        const lines = input.lines.map((l, i) => {
            const priceCents = amountToCents(l.price, `lines[${i}].price`);
            return {
                receiptLineType: "Sale",
                receiptLineNo: i + 1,
                receiptLineHSCode: l.hsCode ?? null,
                receiptLineName: l.name,
                receiptLinePrice: centsToAmount(priceCents),
                receiptLineQuantity: l.quantity,
                receiptLineTotal: centsToAmount(Math.round(priceCents * l.quantity)),
                taxCode: l.taxCode ?? null,
                taxPercent: l.taxPercent ?? null,
                taxID: l.taxId,
            };
        });
        const taxes = buildReceiptTaxes(lines, inclusive);
        const receiptTotalCents = lines.reduce((sum, l) => sum + toCents(l.receiptLineTotal), 0) +
            (inclusive ? 0 : taxes.reduce((sum, t) => sum + toCents(t.taxAmount), 0));
        const receiptTotal = centsToAmount(receiptTotalCents);
        const paymentsTotalCents = input.payments.reduce((sum, p, i) => sum + amountToCents(p.amount, `payments[${i}].amount`), 0);
        if (paymentsTotalCents !== receiptTotalCents) {
            throw new Error(`Payments (${centsToAmount(paymentsTotalCents)}) do not equal receipt total (${receiptTotal})`);
        }
        const unsigned = {
            receiptType,
            receiptCurrency: input.currency,
            receiptCounter: s.receiptCounter + 1,
            receiptGlobalNo: s.receiptGlobalNo + 1,
            invoiceNo: input.invoiceNo,
            buyerData: input.buyer ?? null,
            receiptNotes: input.notes ?? null,
            receiptDate: fdmsDateTime(date),
            creditDebitNote: input.creditDebitNote ?? null,
            receiptLinesTaxInclusive: inclusive,
            receiptLines: lines,
            receiptTaxes: taxes,
            receiptPayments: input.payments.map((p, i) => ({
                moneyTypeCode: p.moneyType,
                paymentAmount: centsToAmount(amountToCents(p.amount, `payments[${i}].amount`)),
            })),
            receiptTotal,
            receiptPrintForm: "Receipt48",
        };
        const canonical = receiptSigningString(this.device.deviceId, unsigned, s.previousReceiptHash);
        const signature = await signCanonicalString(this.signer, canonical, this.signatureFormat);
        const receipt = { ...unsigned, receiptDeviceSignature: signature };
        const stateAfter = cloneState(s);
        stateAfter.receiptCounter += 1;
        stateAfter.receiptGlobalNo += 1;
        stateAfter.previousReceiptHash = signature.hash;
        stateAfter.previousReceiptDate = fdmsDateTime(date);
        accumulateCounters(stateAfter.counters, receipt);
        return { receipt, date: date.toISOString(), stateAfter };
    }
    /**
     * Advance local state past a signed receipt that has not been submitted,
     * so the next receipt chains after it. The offline queue calls this when
     * it takes a receipt into its journal.
     */
    async applyPrepared(prepared) {
        const s = this.requireDay();
        if (prepared.receipt.receiptGlobalNo !== s.receiptGlobalNo + 1) {
            throw new Error(`Receipt global no ${prepared.receipt.receiptGlobalNo} does not follow ${s.receiptGlobalNo}`);
        }
        this.state = cloneState(prepared.stateAfter);
        await this.persistState();
    }
    /**
     * Submit a signed receipt. The pending marker is written before the
     * request, so a crash or dropped connection at any point leaves enough on
     * disk for reconcile() to finish the job without a duplicate or a gap.
     */
    async submitPrepared(prepared) {
        await this.refusePending();
        await this.storage?.set(KEY_PENDING, JSON.stringify(prepared));
        let response;
        try {
            response = await this.http.request("POST", this.http.devicePath("SubmitReceipt"), { receipt: prepared.receipt });
        }
        catch (err) {
            // A server answer means FDMS did not take the receipt; nothing is
            // pending. A network failure keeps the marker for reconcile().
            if (err instanceof FdmsApiError)
                await this.storage?.delete(KEY_PENDING);
            throw err;
        }
        await this.commitPrepared(prepared, response);
        return {
            receipt: prepared.receipt,
            response,
            qrData: this.qrData(prepared),
        };
    }
    /**
     * Build, sign and submit a receipt. Counters, global numbers, tax summary,
     * hash chain and QR data are all computed here.
     */
    async submitReceipt(input) {
        await this.refusePending();
        return this.submitPrepared(await this.signReceipt(input));
    }
    /** QR data for a receipt, when getConfig() has supplied the qrUrl. */
    qrData(prepared) {
        if (!this.config)
            return undefined;
        return receiptQrData({
            qrUrl: this.config.qrUrl,
            deviceId: this.device.deviceId,
            receiptDate: new Date(prepared.date),
            receiptGlobalNo: prepared.receipt.receiptGlobalNo,
            deviceSignatureBase64: prepared.receipt.receiptDeviceSignature.signature,
        });
    }
    async commitPrepared(prepared, response) {
        var _a;
        // The queue path has already applied stateAfter; the direct path has not.
        if (!this.state || this.state.receiptGlobalNo < prepared.receipt.receiptGlobalNo) {
            this.state = cloneState(prepared.stateAfter);
        }
        for (const v of response?.validationErrors ?? []) {
            if (v.validationErrorColor?.toLowerCase() === "red") {
                ((_a = this.state).redErrors ?? (_a.redErrors = [])).push({
                    receiptGlobalNo: prepared.receipt.receiptGlobalNo,
                    receiptCounter: prepared.receipt.receiptCounter,
                    code: v.validationErrorCode ?? "?",
                    description: v.validationErrorDescription,
                });
            }
        }
        await this.persistState();
        await this.storage?.delete(KEY_PENDING);
    }
    async refusePending() {
        const pending = await this.pendingReceipt();
        if (pending)
            throw new PendingSubmitError(pending.receipt.receiptGlobalNo);
    }
    requireDay() {
        if (!this.state) {
            throw new Error("No fiscal day state. Call openDay(), reconcile() with a Storage, or restoreState() with persisted state.");
        }
        return this.state;
    }
}
// ---------------------------------------------------------------------------
/** State is plain JSON; structuredClone is missing on Hermes. */
function cloneState(state) {
    return JSON.parse(JSON.stringify(state));
}
/**
 * Group lines by tax and compute the receipt tax summary. Arithmetic is in
 * integer cents; each line's tax is rounded on its own, as FDMS does.
 * taxCode is part of the group, so two codes under one taxID stay separate
 * entries, as in the spec's own example.
 */
export function buildReceiptTaxes(lines, taxInclusive) {
    const groups = new Map();
    for (const line of lines) {
        const key = `${line.taxID}|${line.taxPercent ?? ""}|${line.taxCode ?? ""}`;
        const g = groups.get(key) ?? {
            tax: {
                taxCode: line.taxCode ?? null,
                taxPercent: line.taxPercent ?? null,
                taxID: line.taxID,
                taxAmount: 0,
                salesAmountWithTax: 0,
            },
            taxCents: 0,
            salesCents: 0,
        };
        const totalCents = toCents(line.receiptLineTotal);
        const rate = (line.taxPercent ?? 0) / 100;
        const taxCents = taxInclusive
            ? Math.round(totalCents - totalCents / (1 + rate))
            : Math.round(totalCents * rate);
        g.taxCents += taxCents;
        g.salesCents += taxInclusive ? totalCents : totalCents + taxCents;
        groups.set(key, g);
    }
    return [...groups.values()]
        .map((g) => ({
        ...g.tax,
        taxAmount: centsToAmount(g.taxCents),
        salesAmountWithTax: centsToAmount(g.salesCents),
    }))
        .sort(compareReceiptTaxes);
}
/** Fold a submitted receipt into the running fiscal-day counters. */
export function accumulateCounters(counters, receipt) {
    const currency = receipt.receiptCurrency;
    const sign = receipt.receiptType === "CreditNote" ? -1 : 1;
    const byTaxType = receipt.receiptType === "FiscalInvoice"
        ? "SaleByTax"
        : receipt.receiptType === "CreditNote"
            ? "CreditNoteByTax"
            : "DebitNoteByTax";
    const taxByTaxType = receipt.receiptType === "FiscalInvoice"
        ? "SaleTaxByTax"
        : receipt.receiptType === "CreditNote"
            ? "CreditNoteTaxByTax"
            : "DebitNoteTaxByTax";
    const upsert = (match, create, delta) => {
        const existing = counters.find(match);
        if (existing) {
            existing.fiscalCounterValue = centsToAmount(toCents(existing.fiscalCounterValue) + toCents(delta));
        }
        else {
            const c = create();
            c.fiscalCounterValue = centsToAmount(toCents(delta));
            counters.push(c);
        }
    };
    for (const t of receipt.receiptTaxes) {
        upsert((c) => c.fiscalCounterType === byTaxType &&
            c.fiscalCounterCurrency === currency &&
            c.fiscalCounterTaxID === t.taxID, () => ({
            fiscalCounterType: byTaxType,
            fiscalCounterCurrency: currency,
            fiscalCounterTaxID: t.taxID,
            fiscalCounterTaxPercent: t.taxPercent ?? null,
            fiscalCounterValue: 0,
        }), sign * t.salesAmountWithTax);
        upsert((c) => c.fiscalCounterType === taxByTaxType &&
            c.fiscalCounterCurrency === currency &&
            c.fiscalCounterTaxID === t.taxID, () => ({
            fiscalCounterType: taxByTaxType,
            fiscalCounterCurrency: currency,
            fiscalCounterTaxID: t.taxID,
            fiscalCounterTaxPercent: t.taxPercent ?? null,
            fiscalCounterValue: 0,
        }), sign * t.taxAmount);
    }
    for (const p of receipt.receiptPayments) {
        upsert((c) => c.fiscalCounterType === "BalanceByMoneyType" &&
            c.fiscalCounterCurrency === currency &&
            c.fiscalCounterMoneyType === p.moneyTypeCode, () => ({
            fiscalCounterType: "BalanceByMoneyType",
            fiscalCounterCurrency: currency,
            fiscalCounterMoneyType: p.moneyTypeCode,
            fiscalCounterValue: 0,
        }), sign * p.paymentAmount);
    }
}
