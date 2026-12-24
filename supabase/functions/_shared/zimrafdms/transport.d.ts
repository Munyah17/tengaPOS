/**
 * HTTP with mutual TLS is the second thing a platform has to own. The adapter
 * holds the client identity, which must be the same key as the Signer, and
 * hands back headers so the core can learn the server clock.
 */
import { type DeviceIdentity, type FdmsEnvironment } from "./types.js";
export interface TransportRequest {
    method: "GET" | "POST";
    url: string;
    headers: Record<string, string>;
    /** UTF-8 JSON body, already serialised. */
    body?: string;
    timeoutMs: number;
}
export interface TransportResponse {
    status: number;
    /** Lower-cased header names. */
    headers: Record<string, string>;
    text: string;
}
export interface Transport {
    request(req: TransportRequest): Promise<TransportResponse>;
}
export interface FdmsClientOptions {
    environment?: FdmsEnvironment;
    /** Overrides the environment's URL, e.g. a local simulator. No trailing slash. */
    baseUrl?: string;
    /** Request timeout in ms. Default 30_000. */
    timeoutMs?: number;
    /** Called with every response Date header, so a Clock can learn the offset. */
    onServerDate?: (serverDate: Date, roundTripMs: number) => void;
    /**
     * Retries for idempotent calls (GET endpoints and Ping) after a network
     * failure, with jittered backoff. Default 2. SubmitReceipt, OpenDay and
     * CloseDay are never retried here; a lost answer goes through reconcile().
     */
    retries?: number;
}
/**
 * Typed FDMS calls over a Transport: builds device paths and headers, parses
 * JSON, turns problem-details bodies into FdmsApiError.
 */
export declare class FdmsClient {
    private readonly device;
    private readonly transport;
    private readonly options;
    private readonly baseUrl;
    private readonly timeoutMs;
    constructor(device: DeviceIdentity, transport: Transport, options?: FdmsClientOptions);
    request<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T>;
    devicePath(endpoint: string): string;
    publicPath(endpoint: string): string;
}
/**
 * A network failure, as opposed to an FDMS rejection. The offline queue keeps
 * a receipt on a network error and stops on anything else. Adapters throw
 * TransportError so the check does not depend on Node errno codes.
 */
export declare class TransportError extends Error {
    readonly cause?: unknown | undefined;
    constructor(message: string, cause?: unknown | undefined);
}
export declare function isNetworkError(err: unknown): boolean;
