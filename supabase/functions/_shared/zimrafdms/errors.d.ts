/**
 * What FDMS's codes mean and what to do about them.
 *
 * Observed behaviour is authoritative; entries marked `observed` were seen
 * on ZIMRA's test environment on device 37367. The rest come from the API
 * documentation and are starting points until seen live.
 */
export type ErrorColour = "Red" | "Yellow" | "Grey";
export interface ErrorCatalogueEntry {
    code: string;
    /** Red: accepted but the device can no longer close the day. Yellow: accepted, warning only. Grey: request refused outright. */
    colour: ErrorColour;
    cause: string;
    fix: string;
    observed: boolean;
}
export declare const ERROR_CATALOGUE: Record<string, ErrorCatalogueEntry>;
export interface Explanation {
    code: string;
    colour: ErrorColour | "Unknown";
    cause: string;
    fix: string;
    /** False once a Red error has been accepted into the open day. */
    dayStillClosable: boolean;
    /** Short code a non-technical user can read out to support. */
    supportCode: string;
}
/** Plain-language explanation of a code, with a support code built from the operationId. */
export declare function explainCode(code: string, operationId?: string): Explanation;
/**
 * `RCPT030-0HN5` style: the code plus the first path segment of the FDMS
 * operationId, which is what ZIMRA support searches on.
 */
export declare function supportCodeFor(code: string, operationId?: string): string;
