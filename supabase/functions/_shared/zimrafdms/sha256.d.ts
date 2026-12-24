export declare function sha256(data: Uint8Array): Uint8Array;
/** base64(SHA-256(utf8 string)) — the `hash` field of SignatureData. */
export declare function sha256Base64(data: string): string;
