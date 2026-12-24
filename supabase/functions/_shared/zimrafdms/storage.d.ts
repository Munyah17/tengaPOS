/**
 * Key-value persistence for the fiscal state. Three keys are ever written:
 * the day state, the pending-submit marker, and the highest global number
 * issued. Each `set` must be atomic for its key (write-then-rename on a
 * file system, a transaction in SQLite), because the whole crash-safety
 * argument rests on a reader never seeing half a value.
 */
export interface Storage {
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
}
export declare class MemoryStorage implements Storage {
    private readonly items;
    get(key: string): Promise<string | null>;
    set(key: string, value: string): Promise<void>;
    delete(key: string): Promise<void>;
    /** Snapshot for tests. */
    dump(): Record<string, string>;
}
/**
 * Wrap a Storage so every write goes through `guard` first. Tests use it to
 * kill the process (throw) at a chosen write and check what the next start
 * sees.
 */
export declare function guardedStorage(inner: Storage, guard: (op: "set" | "delete", key: string) => void): Storage;
