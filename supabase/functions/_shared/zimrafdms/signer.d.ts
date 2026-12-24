import type { SignatureData } from "./types.js";
export interface Signer {
    /**
     * ASN.1 DER ECDSA P-256 signature over SHA-256 of `data`. The implementation
     * hashes; callers pass the message, not a digest. FDMS rejects raw P1363
     * with RCPT020 / BadCertificateSignature, so DER is not optional.
     */
    sign(data: Uint8Array): Promise<Uint8Array>;
    /** The matching public key as a DER SubjectPublicKeyInfo, for CSR building. */
    publicKeySpki(): Promise<Uint8Array>;
}
export type EcdsaSignatureFormat = "p1363" | "der";
/** Convert a raw IEEE P1363 (r||s) ECDSA signature to ASN.1 DER encoding. */
export declare function p1363ToDer(p1363: Uint8Array): Uint8Array;
/**
 * Convert a DER ECDSA signature back to fixed-width P1363, for the rare
 * caller that asked for `signatureFormat: "p1363"`. Signers hand back DER, so
 * this is the one place the conversion runs backwards.
 */
export declare function derToP1363(der: Uint8Array, byteLength?: number): Uint8Array;
/**
 * Hash and sign a canonical FDMS string. The hash is SHA-256 of the string,
 * base64-encoded; the signature is over the same bytes.
 */
export declare function signCanonicalString(signer: Signer, canonical: string, format?: EcdsaSignatureFormat): Promise<SignatureData>;
