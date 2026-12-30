/** The private storage and the locks between tabs, for the store of zip projects */
import type { ProjectLocks } from "../../app/js/zip/store.ts";
import { FakeDirectory, type FakeFile } from "../fake_fs";

/** What all folders of one storage share */
interface Power {
    /** Writes until the power goes: then everything fails, also tidying up */
    writes: number;
    /** The name of the error, which is `QuotaExceededError` for a full disk: only writing fails then */
    error: string;
}

export class FakeStorage extends FakeDirectory {
    constructor(name = "root", readonly power: Power = { writes: Infinity, error: "AbortError" }) {
        super(name);
    }

    private check() {
        if (this.power.writes < 0 && this.power.error === "AbortError") {
            throw new DOMException("The tab is gone", "AbortError");
        }
    }

    override async getDirectoryHandle(name: string, options: { create?: boolean } = {}): Promise<FakeDirectory> {
        this.check();
        if (options.create && !this.entries.has(name)) {
            this.entries.set(name, new FakeStorage(name, this.power));
        }
        return super.getDirectoryHandle(name, options);
    }

    override async getFileHandle(name: string, options: { create?: boolean } = {}): Promise<FakeFile> {
        this.check();
        const file = await super.getFileHandle(name, options);
        // The file is there, empty, before its first write is complete
        file.failWrite = options.create && --this.power.writes < 0 ? this.power.error : null;
        return file;
    }

    /** As the real one: a folder with something in it needs `recursive` */
    override async removeEntry(name: string, options: { recursive?: boolean } = {}) {
        this.check();
        const entry = this.entries.get(name);
        if (entry instanceof FakeDirectory && entry.entries.size && !options.recursive) {
            throw new DOMException("Not empty", "InvalidModificationError");
        }
        return super.removeEntry(name);
    }

    /** All files below, as paths */
    paths(prefix = ""): string[] {
        return [...this.entries.values()].flatMap((entry) =>
            entry instanceof FakeStorage ? entry.paths(prefix + entry.name + "/") : [prefix + entry.name]);
    }
}

export class FakeLocks implements ProjectLocks {
    readonly held = new Map<string, Promise<unknown>>();

    async request<T>(name: string, options: { ifAvailable?: boolean }, action: (lock: unknown) => Promise<T>): Promise<T> {
        if (options.ifAvailable && this.held.has(name)) {
            return action(null);
        }
        const before = this.held.get(name) ?? Promise.resolve();
        const turn = before.catch(() => {}).then(() => action({ name }));
        this.held.set(name, turn);
        try {
            return await turn;
        } finally {
            if (this.held.get(name) === turn) {
                this.held.delete(name);
            }
        }
    }
}
