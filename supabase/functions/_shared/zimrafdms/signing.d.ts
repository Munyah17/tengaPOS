/**
 * FDMS canonical signing strings, hashing and device signatures.
 *
 * These formats are load-bearing: a single wrong separator or rounding rule
 * yields RCPT010 signature-validation failures. Rules cross-checked against
 * the API documentation and community reference implementations.
 */
import { sha256Base64 } from "./sha256.js";
import type { FiscalDayCounter, Receipt, ReceiptTax } from "./types.js";
/** Convert a currency amount to integer cents, avoiding float drift. */
export declare function toCents(amount: number): number;
/** Format a tax percent exactly as FDMS expects in signing strings: "15.00". */
export declare function formatTaxPercent(percent: number): string;
/** Local date-time in FDMS format: YYYY-MM-DDTHH:mm:ss (no timezone). */
export declare function fdmsDateTime(d?: Date): string;
/** Local date in FDMS fiscal-day format: YYYY-MM-DD. */
export declare function fdmsDate(d?: Date): string;
/**
 * Receipt tax order: taxID ascending, then taxCode alphabetical. taxCode
 * compares by code point, not localeCompare, so the signing string does not
 * depend on the runtime's locale. A missing taxCode sorts first.
 */
export declare function compareReceiptTaxes(a: ReceiptTax, b: ReceiptTax): number;
/**
 * Tax block of the receipt signing string: taxes in compareReceiptTaxes
 * order, each as taxCode + taxPercent(2dp, empty if exempt) +
 * taxAmount(cents) + salesAmountWithTax(cents).
 *
 * Reference: FDMS API spec v7.2, section 13.2.1.
 */
export declare function concatenateReceiptTaxes(taxes: ReceiptTax[]): string;
/**
 * Canonical receipt signing string:
 * deviceID + RECEIPTTYPE + CURRENCY + receiptGlobalNo + receiptDate +
 * receiptTotal(cents) + taxes + previousReceiptHash(base64, omitted for the
 * first receipt of a fiscal day).
 */
export declare function receiptSigningString(deviceId: number, receipt: Omit<Receipt, "receiptDeviceSignature">, previousReceiptHash?: string): string;
/**
 * Canonical fiscal-day (CloseDay) signing string:
 * deviceID + fiscalDayNo + fiscalDayDate(YYYY-MM-DD) + counters, where
 * counters are sorted by (type priority, currency, taxID/moneyType), zero
 * counters skipped, each as TYPE + CURRENCY + [taxPercent 2dp | moneyType] +
 * value(cents).
 */
export declare function fiscalDaySigningString(deviceId: number, fiscalDayNo: number, fiscalDayDate: string, counters: FiscalDayCounter[]): string;
export { sha256Base64 };
export { p1363ToDer, derToP1363, signCanonicalString, type EcdsaSignatureFormat, type Signer, } from "./signer.js";
