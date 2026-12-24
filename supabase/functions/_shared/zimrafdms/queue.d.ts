/**
 * Offline receipt queue. FDMS allows receipts to be issued while offline and
 * submitted retroactively (72-hour grace window). Receipts are numbered,
 * hash-chained and signed at sale time, appended to a journal, and flushed
 * in order when connectivity returns. Order matters: the chain is fixed the
 * moment a receipt is signed.
 */
import type { FiscalDevice, PreparedReceipt, ReceiptInput, SubmittedReceipt } from "./device.js";
import { type Journal } from "./journal.js";
/**
 * 0.3.x storage: a whole-array snapshot. Still accepted; it is wrapped in a
 * Journal. Snapshots written by 0.3.x hold unsigned ReceiptInputs, which
 * are signed at flush time as they always were.
 */
export interface QueueStorage {
    load(): Promise<ReceiptInput[]>;
    save(pending: ReceiptInput[]): Promise<void>;
}
export declare class MemoryQueueStorage implements QueueStorage {
    private items;
    load(): Promise<ReceiptInput[]>;
    save(pending: ReceiptInput[]): Promise<void>;
}
/** Journal over a legacy QueueStorage. Committed records are dropped from the snapshot. */
export declare function journalFromQueueStorage(storage: QueueStorage): Journal;
export interface FlushResult {
    submitted: SubmittedReceipt[];
    /** Still pending after this flush (network failed again, or a rejection). */
    remaining: number;
    /** Set when flushing stopped on an error. */
    error?: unknown;
}
export declare class OfflineReceiptQueue {
    private readonly device;
    private readonly journal;
    private pending;
    private loaded;
    constructor(device: FiscalDevice, journal?: Journal | QueueStorage);
    /** Number of receipts waiting for submission. */
    get size(): number;
    /**
     * Milliseconds since the oldest pending receipt was issued, or undefined
     * when nothing is pending. Warn well before FDMS's 72-hour window.
     */
    get oldestPendingAgeMs(): number | undefined;
    /**
     * Sign a receipt now and journal it for later submission. The device's
     * counters advance immediately so the next sale chains after this one.
     */
    enqueue(input: ReceiptInput): Promise<PreparedReceipt>;
    /**
     * Try to submit a receipt immediately; on network failure, journal it.
     * Always flushes older queued receipts first to preserve ordering.
     */
    submitOrEnqueue(input: ReceiptInput): Promise<SubmittedReceipt | undefined>;
    /**
     * Submit queued receipts in FIFO order, stopping at the first failure.
     * A network error keeps the receipt for next time; any other error is
     * returned in `error` and nothing after it is attempted.
     */
    flush(): Promise<FlushResult>;
    private submitOne;
    private take;
    private ensureLoaded;
}
