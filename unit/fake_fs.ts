/**
 * An in-memory stand-in for a directory handle, with what the local backend
 * uses of the File System Access API, and switches for what a real disk can do.
 */
type Node = FakeDirectory | FakeFile;

let clock = 1000;

function error(name: string): DOMException {
    return new DOMException(name, name);
}

export class FakeFile {
    readonly kind = "file";
    data = new Uint8Array();
    modified = clock++;
    /** getFile() rejects with a DOMException of this name */
    failRead: string | null = null;
    /** Writing to the temporary file fails with this */
    failWrite: string | null = null;
    /** Runs after the temporary file is written, before the swap */
    onWritten: (() => void) | null = null;

    constructor(readonly name: string) {}

    set(content: string) {
        this.data = new TextEncoder().encode(content);
        this.modified = clock++;
    }

    get text() {
        return new TextDecoder("utf-8", { ignoreBOM: true }).decode(this.data);
    }

    async getFile() {
        if (this.failRead) {
            throw error(this.failRead);
        }
        return new File([this.data], this.name, { lastModified: this.modified });
    }

    async createWritable() {
        let pending = new Uint8Array();
        return {
            write: async (data: Uint8Array) => {
                if (this.failWrite) {
                    throw error(this.failWrite);
                }
                pending = data.slice();
                this.onWritten?.();
            },
            close: async () => {
                this.data = pending;
                this.modified = clock++;
            },
            abort: async () => {}
        };
    }
}

export class FakeDirectory {
    readonly kind = "directory";
    readonly entries = new Map<string, Node>();
    /** The folder was moved away */
    gone = false;
    permission: PermissionState = "granted";

    constructor(
        readonly name = "root",
        /** Like the disks of Mac and Windows */
        readonly caseInsensitive = false
    ) {}

    private find(name: string): Node | undefined {
        if (this.gone) {
            throw error("NotFoundError");
        }
        if (!this.caseInsensitive) {
            return this.entries.get(name);
        }
        return [...this.entries].find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
    }

    async getFileHandle(name: string, options: { create?: boolean } = {}): Promise<FakeFile> {
        let node = this.find(name);
        if (!node && options.create) {
            this.entries.set(name, (node = new FakeFile(name)));
        }
        if (!node) {
            throw error("NotFoundError");
        }
        if (node.kind !== "file") {
            throw error("TypeMismatchError");
        }
        return node;
    }

    async getDirectoryHandle(name: string, options: { create?: boolean } = {}): Promise<FakeDirectory> {
        let node = this.find(name);
        if (!node && options.create) {
            this.entries.set(name, (node = new FakeDirectory(name, this.caseInsensitive)));
        }
        if (!node) {
            throw error("NotFoundError");
        }
        if (node.kind !== "directory") {
            throw error("TypeMismatchError");
        }
        return node;
    }

    async removeEntry(name: string) {
        const node = this.find(name);
        if (!node) {
            throw error("NotFoundError");
        }
        this.entries.delete(node.name);
    }

    async *values(): AsyncGenerator<Node> {
        if (this.gone) {
            throw error("NotFoundError");
        }
        yield* this.entries.values();
    }

    async *keys(): AsyncGenerator<string> {
        yield* this.entries.keys();
    }

    /** Creates a file and the directories above it */
    async put(path: string, content: string): Promise<FakeFile> {
        const parts = path.split("/").filter(Boolean);
        const name = parts.pop()!;
        let directory: FakeDirectory = this;
        for (const part of parts) {
            directory = await directory.getDirectoryHandle(part, { create: true });
        }
        const file = await directory.getFileHandle(name, { create: true });
        file.set(content);
        return file;
    }
}
