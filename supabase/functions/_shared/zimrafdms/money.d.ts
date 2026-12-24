/**
 * Amounts as integer cents.
 *
 * FDMS signs over cents, and a float that drifted by 1e-15 changes the
 * canonical string and yields RCPT010. Callers pass either a whole number of
 * major units (`price: 115`, exact in binary) or a `Money` built from a
 * decimal string (`cents("11.50")`). A fractional JS number is refused
 * rather than rounded, because by the time it arrives we cannot tell
 * 11.5 from 11.499999.
 */
export interface Money {
    readonly cents: number;
}
/** Parse a decimal string with up to two places into cents, exactly. */
export declare function cents(amount: string): Money;
/** Wrap a value that is already in cents. */
export declare function fromCents(value: number): Money;
export declare function isMoney(v: unknown): v is Money;
/**
 * Cents from a ReceiptInput amount. `field` names the offending input in
 * the error, e.g. "lines[2].price".
 */
export declare function amountToCents(v: number | Money, field: string): number;
/** Decimal number for the FDMS wire format, e.g. 11500 -> 115. */
export declare function centsToAmount(c: number): number;
/** Format cents as a decimal string, e.g. 11550 -> "115.50". */
export declare function formatCents(c: number): string;
/**
 * Convert amounts that arrived through JSON, where 2.5 was written as the
 * text "2.5" and is exact to two places. Fractional numbers with at most
 * two decimals become Money; anything finer is refused. Use this at the
 * edge (a CLI file, an MCP tool call), not inside application code, where
 * `cents()` on the original string is the honest conversion.
 */
export declare function moneyFromJsonNumber(v: unknown, field: string): number | Money;
/** Apply moneyFromJsonNumber to every amount in a ReceiptInput-shaped object. */
export declare function receiptInputFromJson<T extends {
    lines: {
        price: unknown;
    }[];
    payments: {
        amount: unknown;
    }[];
}>(input: T): T;
