/**
 * Data content of the verification QR code printed on every fiscal receipt:
 * qrUrl + deviceId(10 digits) + receiptDate(ddMMyyyy) + receiptGlobalNo(10
 * digits) + first 16 hex chars of MD5 over the raw signature bytes.
 *
 * Scanning it against https://fdms.zimra.co.zw validates the invoice.
 */
export declare function receiptQrData(params: {
    /** qrUrl from GetConfig, e.g. "https://fdmsapitest.zimra.co.zw/" */
    qrUrl: string;
    deviceId: number;
    /** The receipt's receiptDate (device local time). */
    receiptDate: Date;
    receiptGlobalNo: number;
    /** base64 device signature of the receipt (receiptDeviceSignature.signature). */
    deviceSignatureBase64: string;
}): string;
