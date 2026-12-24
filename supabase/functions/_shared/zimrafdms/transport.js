/**
 * HTTP with mutual TLS is the second thing a platform has to own. The adapter
 * holds the client identity, which must be the same key as the Signer, and
 * hands back headers so the core can learn the server clock.
 */
import { FDMS_BASE_URLS, FdmsApiError } from "./types.js";
/**
 * Typed FDMS calls over a Transport: builds device paths and headers, parses
 * JSON, turns problem-details bodies into FdmsApiError.
 */
export class FdmsClient {
    constructor(device, transport, options = {}) {
        this.device = device;
        this.transport = transport;
        this.options = options;
        this.baseUrl = options.baseUrl ?? FDMS_BASE_URLS[options.environment ?? "test"];
        this.timeoutMs = options.timeoutMs ?? 30000;
    }
    async request(method, path, body) {
        const payload = body === undefined ? undefined : JSON.stringify(body);
        const req = {
            method,
            url: this.baseUrl + path,
            headers: {
                Accept: "application/json",
                DeviceModelName: this.device.modelName,
                DeviceModelVersion: this.device.modelVersion,
                ...(payload ? { "Content-Type": "application/json" } : {}),
            },
            body: payload,
            timeoutMs: this.timeoutMs,
        };
        const idempotent = method === "GET" || path.endsWith("/Ping");
        const attempts = idempotent ? 1 + (this.options.retries ?? 2) : 1;
        let started = Date.now();
        let res;
        for (let attempt = 1;; attempt++) {
            try {
                started = Date.now();
                res = await this.transport.request(req);
                break;
            }
            catch (err) {
                if (attempt >= attempts || !isNetworkError(err))
                    throw err;
                const backoff = 200 * 2 ** (attempt - 1) + Math.random() * 200;
                await new Promise((r) => setTimeout(r, backoff));
            }
        }
        const date = res.headers["date"];
        if (date && this.options.onServerDate) {
            const parsed = new Date(date);
            if (!Number.isNaN(parsed.getTime()))
                this.options.onServerDate(parsed, Date.now() - started);
        }
        const operationId = res.headers["operationid"];
        if (res.status < 200 || res.status >= 300) {
            let problem;
            try {
                problem = JSON.parse(res.text);
            }
            catch {
                /* non-JSON body */
            }
            throw new FdmsApiError(res.status, problem, operationId);
        }
        return (res.text ? JSON.parse(res.text) : undefined);
    }
    devicePath(endpoint) {
        return `/Device/v1/${this.device.deviceId}/${endpoint}`;
    }
    publicPath(endpoint) {
        return `/Public/v1/${this.device.deviceId}/${endpoint}`;
    }
}
/**
 * A network failure, as opposed to an FDMS rejection. The offline queue keeps
 * a receipt on a network error and stops on anything else. Adapters throw
 * TransportError so the check does not depend on Node errno codes.
 */
export class TransportError extends Error {
    constructor(message, cause) {
        super(message);
        this.cause = cause;
        this.name = "TransportError";
    }
}
export function isNetworkError(err) {
    if (err instanceof TransportError)
        return true;
    if (!(err instanceof Error))
        return false;
    const code = err.code;
    return (code === "ECONNREFUSED" ||
        code === "ECONNRESET" ||
        code === "ENOTFOUND" ||
        code === "ETIMEDOUT" ||
        code === "EAI_AGAIN" ||
        /timed out|network request failed/i.test(err.message));
}
