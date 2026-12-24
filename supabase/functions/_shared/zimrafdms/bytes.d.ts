/**
 * Byte helpers with no platform dependency. The core uses Uint8Array
 * everywhere; Buffer only exists in Node and breaks Hermes, Deno and browsers.
 */
/** UTF-8 encode without TextEncoder, which Hermes only added in RN 0.74. */
export declare function utf8Bytes(s: string): Uint8Array;
export declare function utf8String(bytes: Uint8Array): string;
export declare function toBase64(bytes: Uint8Array): string;
export declare function fromBase64(s: string): Uint8Array;
export declare function toHex(bytes: Uint8Array): string;
export declare function concatBytes(...parts: Uint8Array[]): Uint8Array;
/** Strip PEM armour and decode the DER body. Accepts any label. */
export declare function pemToDer(pem: string): Uint8Array;
/** Wrap DER bytes in PEM armour with 64-character lines. */
export declare function derToPem(der: Uint8Array, label: string): string;
