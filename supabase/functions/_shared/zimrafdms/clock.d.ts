/**
 * Where receipt dates come from. A POS terminal with a drifted clock gets
 * RCPT030 (Red) on every receipt and cannot close its day, so the core
 * learns the offset to FDMS from response Date headers and uses that.
 */
export interface Clock {
    now(): Date;
}
export declare const systemClock: Clock;
export declare class ServerCorrectedClock implements Clock {
    private readonly base;
    private offset;
    private samples;
    constructor(base?: Clock);
    /** Milliseconds to add to the local clock to reach server time. */
    get offsetMs(): number;
    /** How many server responses have contributed to the offset. */
    get confidence(): number;
    /**
     * Feed a server Date header. HTTP dates resolve to whole seconds and the
     * response was sent about half a round trip ago, so both are corrected
     * for; the running average smooths per-request jitter.
     */
    learn(serverDate: Date, roundTripMs?: number): void;
    now(): Date;
}
