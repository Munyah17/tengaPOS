export const systemClock = { now: () => new Date() };
export class ServerCorrectedClock {
    constructor(base = systemClock) {
        this.base = base;
        this.offset = 0;
        this.samples = 0;
    }
    /** Milliseconds to add to the local clock to reach server time. */
    get offsetMs() {
        return this.offset;
    }
    /** How many server responses have contributed to the offset. */
    get confidence() {
        return this.samples;
    }
    /**
     * Feed a server Date header. HTTP dates resolve to whole seconds and the
     * response was sent about half a round trip ago, so both are corrected
     * for; the running average smooths per-request jitter.
     */
    learn(serverDate, roundTripMs = 0) {
        const estimate = serverDate.getTime() + roundTripMs / 2 - this.base.now().getTime();
        this.samples += 1;
        this.offset = this.samples === 1 ? estimate : this.offset + (estimate - this.offset) / Math.min(this.samples, 8);
    }
    now() {
        return new Date(this.base.now().getTime() + this.offset);
    }
}
