export class MemoryStorage {
    constructor() {
        this.items = new Map();
    }
    async get(key) {
        return this.items.get(key) ?? null;
    }
    async set(key, value) {
        this.items.set(key, value);
    }
    async delete(key) {
        this.items.delete(key);
    }
    /** Snapshot for tests. */
    dump() {
        return Object.fromEntries(this.items);
    }
}
/**
 * Wrap a Storage so every write goes through `guard` first. Tests use it to
 * kill the process (throw) at a chosen write and check what the next start
 * sees.
 */
export function guardedStorage(inner, guard) {
    return {
        get: (k) => inner.get(k),
        set: async (k, v) => {
            guard("set", k);
            await inner.set(k, v);
        },
        delete: async (k) => {
            guard("delete", k);
            await inner.delete(k);
        },
    };
}
