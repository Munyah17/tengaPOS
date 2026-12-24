/**
 * Transport over the platform's global fetch. Enough for the Public endpoints
 * (registration, server certificate), which need no client certificate.
 * Device endpoints need mTLS, which fetch cannot do; use a platform adapter.
 */
import { type Transport, type TransportRequest, type TransportResponse } from "./transport.js";
export declare class FetchTransport implements Transport {
    private readonly fetchFn;
    constructor(fetchFn?: typeof fetch);
    request(req: TransportRequest): Promise<TransportResponse>;
}
