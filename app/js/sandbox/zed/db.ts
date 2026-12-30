import type { HostDbApi } from "../../../types/sandbox";
import type { ZedbStore } from "../../../types/services";
import { method, Refused, type HostModule } from "../api.ts";
import { ownStore } from "../policy.ts";
import type { Principal } from "../principal.ts";
import { anything, list, optional, record, text, type Check } from "../validate.ts";

const storeName = text(200);
const keys = list(anything, 100_000) as Check<IDBValidKey[]>;
const query = list(anything, 6);

/** Opens the store that `name` means to this caller: one of its own, never another's */
function openStore(caller: Principal, name: string, mode: "readStore" | "writeStore"): ZedbStore {
    const db = zed.getService("db").get();
    if (!db) {
        throw new Error("DB not available yet");
    }
    const store = ownStore(caller, name);
    if (store === null || !db.getObjectStoreNames().contains(store)) {
        throw new Refused("No such database: " + name);
    }
    return db[mode](store);
}

export default {
    getMany: method([storeName, keys], (caller, name, wanted) => {
        const store = openStore(caller, name, "readStore");
        return Promise.all(wanted.map((key) => store.get(key)));
    }),
    putMany: method([storeName, list(record, 100_000)], (caller, name, objects) => {
        const store = openStore(caller, name, "writeStore");
        return Promise.all(objects.map((object) => store.put(object)));
    }),
    deleteMany: method([storeName, keys], (caller, name, wanted) => {
        const store = openStore(caller, name, "writeStore");
        return Promise.all(wanted.map((key) => store.delete(key)));
    }),
    getAll: method([storeName, optional(record)], (caller, name, options) =>
        openStore(caller, name, "readStore").getAll(null, options)),
    query: method([storeName, query], (caller, name, operands) =>
        openStore(caller, name, "readStore").query(...operands)),
    queryIndex: method([storeName, text(200), query], (caller, name, indexName, operands) =>
        openStore(caller, name, "readStore").index(indexName).query(...operands))
} satisfies HostModule<HostDbApi>;
