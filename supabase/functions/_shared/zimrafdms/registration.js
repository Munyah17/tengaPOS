import { buildCsr, deviceCommonName } from "./csr.js";
import { FdmsClient } from "./transport.js";
import { FetchTransport } from "./fetch-transport.js";
import { FDMS_BASE_URLS, FdmsApiError, } from "./types.js";
/**
 * Register a device whose key already lives in `signer`: build and sign the
 * CSR, POST /Public/v1/{deviceID}/RegisterDevice with the activation key, and
 * return the issued certificate. The key never has to be exportable.
 */
export async function registerDevice(device, activationKey, signer, options = {}) {
    const commonName = deviceCommonName(device.serialNumber, device.deviceId, options.clientPrefix);
    const csrPem = await buildCsr(signer, commonName);
    const client = new FdmsClient(device, options.transport ?? new FetchTransport(), {
        environment: options.environment,
        baseUrl: options.baseUrl,
    });
    const body = { certificateRequest: csrPem, activationKey };
    const data = await client.request("POST", client.publicPath("RegisterDevice"), body);
    return { certificatePem: data.certificate, csrPem, commonName, operationId: data.operationID };
}
/**
 * GET /Public/v1/GetServerCertificate: the FDMS server certificate chain,
 * used to validate server signatures on receipts.
 */
export async function getServerCertificate(environment = "test", thumbprint, transport = new FetchTransport(), baseUrl = FDMS_BASE_URLS[environment]) {
    const query = thumbprint ? "?thumbprint=" + encodeURIComponent(thumbprint) : "";
    const url = baseUrl + "/Public/v1/GetServerCertificate" + query;
    const res = await transport.request({ method: "GET", url, headers: {}, timeoutMs: 30000 });
    if (res.status < 200 || res.status >= 300)
        throw new FdmsApiError(res.status, undefined);
    return JSON.parse(res.text).certificate;
}
