import type { Signer } from "./signer.js";
/**
 * Device name required by FDMS in the CSR subject CN:
 * [CLIENT]-[serial]-[zero-padded 10-digit deviceId], e.g. ZIMRA-GOKOSDK001-0000037367
 */
export declare function deviceCommonName(serialNumber: string, deviceId: number, client?: string): string;
/**
 * Build and sign a CSR in the format FDMS expects: ECC secp256r1,
 * ecdsa-with-SHA256, a single CN in the subject, no attributes.
 */
export declare function buildCsr(signer: Signer, commonName: string): Promise<string>;
