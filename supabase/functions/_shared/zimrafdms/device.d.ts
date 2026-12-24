import { FdmsClient, type FdmsClientOptions, type Transport } from "./transport.js";
import { type Signer, type EcdsaSignatureFormat } from "./signer.js";
import { ServerCorrectedClock, type Clock } from "./clock.js";
import { type Money } from "./money.js";
import type { Storage } from "./storage.js";
import { FdmsApiError, type CloseDayResponse, type DeviceIdentity, type FiscalDayCounter, type GetConfigResponse, type GetStatusResponse, type MoneyType, type OpenDayResponse, type PingResponse, type Receipt, type ReceiptLine, type ReceiptTax, type ReceiptType, type SubmitReceiptResponse } from "./types.js";
export interface ReceiptLineInput {
    name: string;
    /**
     * Unit price, tax-inclusive if linesTaxInclusive. A whole number of major
     * units or `cents("11.50")`; a fractional number throws. See money.ts.
     */
    price: number | Money;
    quantity: number;
    taxId: number;
    /** Percent for taxed lines; null/undefined for exempt lines. */
    taxPercent?: number | null;
    taxCode?: string;
    hsCode?: string;
}
export interface ReceiptInput {
    receiptType?: ReceiptType;
    currency: string;
    invoiceNo: string;
    lines: ReceiptLineInput[];
    payments: {
        moneyType: MoneyType;
        amount: number | Money;
    }[];
    linesTaxInclusive?: boolean;
    receiptDate?: Date;
    notes?: string;
    buyer?: Receipt["buyerData"];
    /** Required for CreditNote/DebitNote: reference to the original receipt. */
    creditDebitNote?: Receipt["creditDebitNote"];
}
export interface FiscalDayState {
    fiscalDayNo: number;
    fiscalDayDate: string;
    receiptCounter: number;
    receiptGlobalNo: number;
    previousReceiptHash?: string;
    /** fdmsDateTime of the last submitted receipt — FDMS requires strictly increasing receiptDates (RCPT030). */
    previousReceiptDate?: string;
    counters: FiscalDayCounter[];
    /**
     * Receipts FDMS accepted with a Red validation error. A day carrying one
     * can no longer be closed by the device (CloseDay fails with
     * ReceiptsWithValidationErrors); only ZIMRA can close it.
     */
    redErrors?: RedValidationError[];
}
export interface RedValidationError {
    receiptGlobalNo: number;
    receiptCounter: number;
    code: string;
    description?: string;
}
/**
 * A receipt that has been numbered, hash-chained and signed but not yet
 * accepted by FDMS. Plain JSON, so it can sit in a journal or a pending
 * marker across a restart.
 */
export interface PreparedReceipt {
    receipt: Receipt;
    /** ISO timestamp of the receiptDate, for the QR code after a restart. */
    date: string;
    /** Day state once this receipt is committed, minus any Red errors FDMS reports. */
    stateAfter: FiscalDayState;
}
/** Thrown by closeDay() when the day holds Red validation errors. */
export declare class DayNotClosableError extends Error {
    readonly fiscalDayNo: number;
    readonly redErrors: RedValidationError[];
    constructor(fiscalDayNo: number, redErrors: RedValidationError[]);
}
/**
 * Thrown when a receipt is submitted or a day closed while a previous
 * submit is still unresolved: the marker was written, the process died or
 * the network dropped before FDMS answered. Call reconcile() first.
 */
export declare class PendingSubmitError extends Error {
    readonly receiptGlobalNo: number;
    constructor(receiptGlobalNo: number);
}
export type ReconcileResult = {
    action: "none";
}
/** FDMS already had the receipt; local state caught up. */
 | {
    action: "confirmed";
    receiptGlobalNo: number;
}
/** FDMS did not have it; the same signed receipt was sent again and accepted. */
 | {
    action: "resubmitted";
    receiptGlobalNo: number;
    response: SubmitReceiptResponse;
}
/** FDMS refused the resubmit. Counters were not advanced; the receipt is dropped. */
 | {
    action: "rejected";
    receiptGlobalNo: number;
    error: FdmsApiError;
};
export interface SubmittedReceipt {
    receipt: Receipt;
    response: SubmitReceiptResponse;
    /** Data string to encode into the printed QR code. */
    qrData?: string;
}
/** Everything a platform has to supply. See the Signer and Transport docs. */
export interface FiscalDeviceDeps {
    signer: Signer;
    transport: Transport;
    /**
     * Source of receipt and fiscal-day dates. Wrapped in a ServerCorrectedClock
     * unless it already is one, so dates track FDMS rather than the device.
     */
    clock?: Clock;
    /**
     * Where day state and the pending-submit marker live. Without it the
     * device is in-memory only and the caller owns getState()/restoreState().
     */
    storage?: Storage;
}
export interface FiscalDeviceOptions extends FdmsClientOptions {
    signatureFormat?: EcdsaSignatureFormat;
}
/**
 * High-level fiscal device client. Owns the stateful parts of FDMS everyone
 * gets wrong: receipt counters, the receipt hash chain, fiscal-day counter
 * accumulation and day-close signing.
 *
 * With a Storage, state is persisted before every FDMS call and a restart
 * picks up exactly where it stopped via reconcile(). Without one, persist
 * `getState()` after every receipt and pass it back via `restoreState()`.
 */
export declare class FiscalDevice {
    protected readonly device: DeviceIdentity;
    private readonly options;
    protected readonly http: FdmsClient;
    protected readonly signer: Signer;
    protected readonly storage?: Storage;
    /** Server-corrected clock; `offsetMs` and `confidence` are readable. */
    readonly clock: ServerCorrectedClock;
    private state?;
    private config?;
    constructor(device: DeviceIdentity, deps: FiscalDeviceDeps, options?: FiscalDeviceOptions);
    private get signatureFormat();
    getState(): FiscalDayState | undefined;
    restoreState(state: FiscalDayState): void;
    /** Highest receipt global number this device has issued, from storage. */
    lastIssuedGlobalNo(): Promise<number | undefined>;
    private persistState;
    private loadPersistedState;
    /** The receipt whose submit is unresolved, if any. */
    pendingReceipt(): Promise<PreparedReceipt | undefined>;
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
    reconcile(): Promise<ReconcileResult>;
    /**
     * Forget the pending marker without asking FDMS. Only for a caller that
     * has taken ownership of the receipt itself, such as the offline queue
     * moving a receipt into its journal after a network failure.
     */
    discardPending(): Promise<void>;
    getConfig(): Promise<GetConfigResponse>;
    getStatus(): Promise<GetStatusResponse>;
    ping(): Promise<PingResponse>;
    /**
     * Renew the device certificate before expiry (GetConfig's
     * certificateValidTill tells you when). The CSR is signed by `signer`,
     * which defaults to the device's own key, so a hardware key keeps the same
     * key pair across renewals. Persist the returned certificate and reconnect.
     */
    renewCertificate(signer?: Signer): Promise<{
        csrPem: string;
        certificatePem: string;
        operationId: string;
    }>;
    /**
     * Open a fiscal day. Receipt global numbers continue from the largest of
     * the server's `lastReceiptGlobalNo`, the highest number in storage, and
     * `opts.lastReceiptGlobalNo`. FDMS reports the number of the receipt with
     * the latest receiptDate, not the highest issued, so after a future-dated
     * receipt it under-reports and the local record wins.
     */
    openDay(fiscalDayNo?: number, opened?: Date, opts?: {
        lastReceiptGlobalNo?: number;
    }): Promise<OpenDayResponse>;
    /**
     * Sign and submit CloseDay. Refuses up front when the day holds Red
     * validation errors, since FDMS will fail the close anyway; pass
     * `{ force: true }` to submit regardless. Local state is cleared once
     * FDMS accepts the request; the close itself completes asynchronously
     * (poll getStatus() for FiscalDayClosed).
     */
    closeDay(opts?: {
        force?: boolean;
    }): Promise<CloseDayResponse>;
    /** Delete the stored day state. Call once GetStatus reports FiscalDayClosed. */
    clearPersistedState(): Promise<void>;
    /**
     * Number, hash-chain and sign a receipt against the current state without
     * submitting it or advancing counters. The offline queue uses this to fix
     * the chain at sale time; submitReceipt() uses it and submits in one step.
     */
    signReceipt(input: ReceiptInput): Promise<PreparedReceipt>;
    /**
     * Advance local state past a signed receipt that has not been submitted,
     * so the next receipt chains after it. The offline queue calls this when
     * it takes a receipt into its journal.
     */
    applyPrepared(prepared: PreparedReceipt): Promise<void>;
    /**
     * Submit a signed receipt. The pending marker is written before the
     * request, so a crash or dropped connection at any point leaves enough on
     * disk for reconcile() to finish the job without a duplicate or a gap.
     */
    submitPrepared(prepared: PreparedReceipt): Promise<SubmittedReceipt>;
    /**
     * Build, sign and submit a receipt. Counters, global numbers, tax summary,
     * hash chain and QR data are all computed here.
     */
    submitReceipt(input: ReceiptInput): Promise<SubmittedReceipt>;
    /** QR data for a receipt, when getConfig() has supplied the qrUrl. */
    qrData(prepared: PreparedReceipt): string | undefined;
    private commitPrepared;
    private refusePending;
    private requireDay;
}
/**
 * Group lines by tax and compute the receipt tax summary. Arithmetic is in
 * integer cents; each line's tax is rounded on its own, as FDMS does.
 * taxCode is part of the group, so two codes under one taxID stay separate
 * entries, as in the spec's own example.
 */
export declare function buildReceiptTaxes(lines: ReceiptLine[], taxInclusive: boolean): ReceiptTax[];
/** Fold a submitted receipt into the running fiscal-day counters. */
export declare function accumulateCounters(counters: FiscalDayCounter[], receipt: Receipt): void;
