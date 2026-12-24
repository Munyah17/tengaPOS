/**
 * zimra-fdms/core: the fiscal engine with no platform imports. Everything
 * here runs on Node, Bun, Deno, Hermes and browsers unchanged. Platforms
 * supply a Signer and a Transport; see zimra-fdms/node for the Node ones.
 */
export { registerDevice, getServerCertificate, } from "./registration.js";
export { buildCsr, deviceCommonName } from "./csr.js";
export { FiscalDevice, DayNotClosableError, PendingSubmitError, buildReceiptTaxes, accumulateCounters, } from "./device.js";
export { OfflineReceiptQueue, MemoryQueueStorage, journalFromQueueStorage, } from "./queue.js";
export { receiptSigningString, fiscalDaySigningString, concatenateReceiptTaxes, toCents, fdmsDate, fdmsDateTime, formatTaxPercent, } from "./signing.js";
export { signCanonicalString, p1363ToDer, derToP1363, } from "./signer.js";
export { sha256, sha256Base64 } from "./sha256.js";
export { md5 } from "./md5.js";
export { utf8Bytes, utf8String, toBase64, fromBase64, toHex, concatBytes, pemToDer, derToPem, } from "./bytes.js";
export { FdmsClient, TransportError, isNetworkError, } from "./transport.js";
export { FetchTransport } from "./fetch-transport.js";
export { ServerCorrectedClock, systemClock } from "./clock.js";
export { receiptQrData } from "./qr.js";
export { cents, fromCents, isMoney, amountToCents, centsToAmount, formatCents, moneyFromJsonNumber, receiptInputFromJson, } from "./money.js";
export { MemoryStorage, guardedStorage } from "./storage.js";
export { MemoryJournal } from "./journal.js";
export * from "./types.js";
export { ERROR_CATALOGUE, explainCode, supportCodeFor } from "./errors.js";
