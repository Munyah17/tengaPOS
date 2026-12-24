export class MemoryJournal {
    constructor() {
        this.records = [];
        this.cursor = 0;
    }
    async append(record) {
        this.records.push(record);
    }
    async readFrom(cursor) {
        return this.records.slice(cursor).map((record, i) => ({ cursor: cursor + i, record }));
    }
    async commit(cursor) {
        this.cursor = Math.max(this.cursor, cursor);
    }
    async committed() {
        return this.cursor;
    }
}
