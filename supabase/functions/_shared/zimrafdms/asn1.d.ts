export declare function derTlv(tag: number, content: Uint8Array): Uint8Array;
export declare const derSequence: (...items: Uint8Array[]) => Uint8Array<ArrayBufferLike>;
export declare const derSet: (...items: Uint8Array[]) => Uint8Array<ArrayBufferLike>;
export declare function derInteger(value: number): Uint8Array;
/** Encode a dotted OID, e.g. "1.2.840.10045.4.3.2" for ecdsa-with-SHA256. */
export declare function derOid(dotted: string): Uint8Array;
/**
 * PrintableString where the value allows it, UTF8String otherwise. FDMS device
 * common names are printable, and matching the encoding @peculiar/x509 picked
 * keeps requests from the two builders byte-identical.
 */
export declare function derString(value: string): Uint8Array;
/** BIT STRING with a zero unused-bits prefix, which is all X.509 needs here. */
export declare function derBitString(content: Uint8Array): Uint8Array;
/** Context-specific constructed tag, e.g. [0] for CSR attributes. */
export declare function derContext(index: number, content: Uint8Array): Uint8Array;
