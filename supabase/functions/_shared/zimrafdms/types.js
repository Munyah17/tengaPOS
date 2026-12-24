/**
 * FDMS API types. Derived from ZIMRA's published OpenAPI specs (spec/*.json).
 */
import { ERROR_CATALOGUE, explainCode, supportCodeFor } from "./errors.js";
export const FDMS_BASE_URLS = {
    test: "https://fdmsapitest.zimra.co.zw",
    production: "https://fdmsapi.zimra.co.zw",
};
/** One-line hints per code, derived from the error catalogue. */
export const FDMS_ERROR_HINTS = Object.fromEntries(Object.values(ERROR_CATALOGUE).map((e) => [e.code, e.cause]));
export class FdmsApiError extends Error {
    constructor(status, problem, operationId) {
        const code = problem?.errorCode;
        const hint = code ? FDMS_ERROR_HINTS[code] : undefined;
        super([
            problem?.detail ?? problem?.title ?? `FDMS request failed with HTTP ${status}`,
            code ? `(errorCode: ${code})` : undefined,
            hint,
        ]
            .filter(Boolean)
            .join(" "));
        this.status = status;
        this.problem = problem;
        this.operationId = operationId;
        this.name = "FdmsApiError";
        this.hint = hint;
        this.supportCode = supportCodeFor(code ?? `HTTP${status}`, operationId);
    }
    /** Cause, fix, colour and whether the day is still closable. */
    explain() {
        return explainCode(this.problem?.errorCode ?? `HTTP${this.status}`, this.operationId);
    }
}
/** Explain a validationErrors entry from SubmitReceipt. */
export function explainValidationError(v, operationId) {
    const ex = explainCode(v.validationErrorCode ?? "?", operationId);
    if (ex.colour === "Unknown" && v.validationErrorColor) {
        ex.colour = v.validationErrorColor;
        ex.dayStillClosable = v.validationErrorColor.toLowerCase() !== "red";
    }
    if (v.validationErrorDescription && ex.cause.startsWith("No explanation"))
        ex.cause = v.validationErrorDescription;
    return ex;
}
