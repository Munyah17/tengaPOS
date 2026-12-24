import type { Signer } from "./signer.js";
import { type Transport } from "./transport.js";
import { type DeviceIdentity, type FdmsEnvironment } from "./types.js";
export interface RegisterDeviceOptions {
    environment?: FdmsEnvironment;
    /** Overrides the environment's URL, e.g. a local simulator. */
    baseUrl?: string;
    /** CN prefix mandated by the tax authority. Defaults to "ZIMRA". */
    clientPrefix?: string;
    /**
     * Transport for the Public endpoints, which need no client certificate.
     * Defaults to global fetch, which every supported runtime provides.
     */
    transport?: Transport;
}
export interface RegisteredDevice {
    /** PEM device certificate issued by FDMS. Pair it with the same Signer for mTLS. */
    certificatePem: string;
    csrPem: string;
    commonName: string;
    operationId: string;
}
/**
 * Register a device whose key already lives in `signer`: build and sign the
 * CSR, POST /Public/v1/{deviceID}/RegisterDevice with the activation key, and
 * return the issued certificate. The key never has to be exportable.
 */
export declare function registerDevice(device: DeviceIdentity, activationKey: string, signer: Signer, options?: RegisterDeviceOptions): Promise<RegisteredDevice>;
/**
 * GET /Public/v1/GetServerCertificate: the FDMS server certificate chain,
 * used to validate server signatures on receipts.
 */
export declare function getServerCertificate(environment?: FdmsEnvironment, thumbprint?: string, transport?: Transport, baseUrl?: string): Promise<string[]>;
