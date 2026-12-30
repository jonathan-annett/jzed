import type { SymbolTag, ZedSymbolModule } from "../../../types/sandbox";
import { method, type HostModule } from "../api.ts";
import { index, list, optional, path, record, text, type Check } from "../validate.ts";

const short = text(10_000);

/** Only the known fields, with their types. The path is that of the indexed file */
const tag: Check<Omit<SymbolTag, "path" | "type"> & { type?: string }> = (value) => {
    const { symbol, locator, type } = record(value);
    const kind = optional(text(100))(type);
    return {
        symbol: short(symbol),
        locator: typeof locator === "number" ? index(locator) : short(locator),
        // Some indexers leave it out
        ...(kind === undefined ? {} : { type: kind })
    };
};

export default {
    updateSymbols: method([path, list(tag, 200_000)], async (caller, file, tags) => {
        // Not waited for: it can take until the database is open
        void zed.getService("symbol").updateSymbols(file, tags.map((entry) => ({ ...entry, path: file }) as SymbolTag));
    }),
    getSymbols: method([optional(record)], (caller, query = {}) => {
        const prefix = optional(short)(query.prefix);
        const file = optional(path)(query.path);
        const limit = optional(index)(query.limit);
        return zed.getService("symbol").getSymbols({
            ...(prefix === undefined ? {} : { prefix }),
            ...(file === undefined ? {} : { path: file }),
            ...(limit === undefined ? {} : { limit })
        });
    })
} satisfies HostModule<ZedSymbolModule>;
