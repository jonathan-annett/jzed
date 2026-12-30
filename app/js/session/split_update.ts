/**
 * Cuts a Yjs update that is too large for one message into several (section 4.3).
 *
 * Every part is an ordinary update, so a device that knows nothing of this takes
 * them as it takes any change. They come in an order in which each builds only on
 * those before it: what has arrived can be used when the connection breaks.
 */
import * as encoding from "lib0/encoding";
import * as Y from "yjs";

type Struct = ReturnType<typeof Y.decodeUpdate>["structs"][number];

/** Clocks from `from` up to but without `to` that a client's text was deleted at */
interface Deleted {
    client: number;
    from: number;
    to: number;
}

interface Piece {
    struct: Struct;
    bytes: number;
}

/** More than a deleted range, or the head of a client's part, ever takes */
const HEAD = 24;

/**
 * The parts have about `most` bytes at most, except where one thing that is not
 * text is larger. The last part has all deletions and nothing else.
 */
export function splitUpdate(update: Uint8Array, most: number): Uint8Array[] {
    if (update.byteLength <= most) {
        return [update];
    }
    const { structs, ds } = Y.decodeUpdate(update);
    const deleted = [...ds.clients].flatMap(([client, items]) => items.map(({ clock, len }) => ({ client, from: clock, to: clock + len })));
    const parts: Uint8Array[] = [];
    let part: Struct[] = [];
    let size = 0;
    const finish = () => {
        if (part.length) {
            // With their deletions, so that deleted text is not shown for a moment
            parts.push(encode(part, deletedAmong(part, deleted)));
        }
        part = [];
        size = 0;
    };
    const add = (pieces: Piece[], bytes: number) => {
        if (size + bytes > most) {
            finish();
        }
        part.push(...pieces.map(({ struct }) => struct));
        size += bytes;
    };
    for (const file of byFile(inOrder(structs).flatMap((struct) => pieces(struct, most)))) {
        const bytes = file.reduce((sum, piece) => sum + piece.bytes, 0);
        if (bytes <= most) {
            add(file, bytes);
        } else {
            file.forEach((piece) => add([piece], piece.bytes));
        }
    }
    finish();
    const each = Math.max(1, Math.floor(most / HEAD));
    do {
        parts.push(encode([], deleted.splice(0, each)));
    } while (deleted.length);
    return parts;
}

/** Each after those that it refers to, as far as they are in the update; those of one client in turn */
function inOrder(structs: readonly Struct[]): Struct[] {
    const waiting = new Map<number, { all: Struct[]; next: number }>();
    for (const struct of structs) {
        const own = waiting.get(struct.id.client);
        own ? own.all.push(struct) : waiting.set(struct.id.client, { all: [struct], next: 0 });
    }
    /** The client that has to go on before this struct can come */
    const needs = (struct: Struct): number | undefined => {
        if (!(struct instanceof Y.Item)) {
            return undefined;
        }
        return [struct.origin, struct.rightOrigin, struct.parent].filter((id) => id instanceof Y.ID).find(({ client, clock }) => {
            const other = client === struct.id.client ? undefined : waiting.get(client);
            return other && other.next < other.all.length && other.all[other.next]!.id.clock <= clock;
        })?.client;
    };
    const ordered: Struct[] = [];
    for (const first of waiting.keys()) {
        const path = [first];
        while (path.length) {
            const own = waiting.get(path.at(-1)!)!;
            if (own.next === own.all.length) {
                path.pop();
                continue;
            }
            const other = needs(own.all[own.next]!);
            // A circle cannot come from Yjs; a stranger's document must not hang here
            if (other !== undefined && !path.includes(other)) {
                path.push(other);
                continue;
            }
            ordered.push(own.all[own.next++]!);
            if (path.length > 1) {
                path.pop();
            }
        }
    }
    return ordered;
}

/** The struct with its size, or a long text as several, linked as Yjs does it when it cuts one */
function pieces(struct: Struct, most: number): Piece[] {
    // A UTF-16 unit takes three bytes at most
    const longest = Math.max(2, Math.floor((most - 1024) / 3));
    if (!(struct instanceof Y.Item && struct.content instanceof Y.ContentString) || struct.length <= longest) {
        const encoder = new Y.UpdateEncoderV1();
        struct.write(encoder, 0);
        return [{ struct, bytes: encoding.length(encoder.restEncoder) + 2 * HEAD }];
    }
    const { id: { client, clock }, origin, rightOrigin, parent, parentSub, content: { str } } = struct;
    const found: Piece[] = [];
    for (let from = 0, to; from < str.length; from = to) {
        to = Math.min(from + longest, str.length);
        if (to < str.length && /[\ud800-\udbff]/.test(str[to - 1]!)) {
            // Yjs would replace both halves of the character
            to--;
        }
        found.push(...pieces(new Y.Item(Y.createID(client, clock + from), null, from ? Y.createID(client, clock + from - 1) : origin,
            null, rightOrigin, parent, parentSub, new Y.ContentString(str.slice(from, to))), Infinity));
    }
    return found;
}

/** A new shared text begins a file: it stays with its first content, so that nobody sees it empty */
function byFile(all: Piece[]): Piece[][] {
    const files: Piece[][] = [];
    for (const piece of all) {
        if (!files.length || piece.struct instanceof Y.Item && piece.struct.content instanceof Y.ContentType) {
            files.push([]);
        }
        files.at(-1)!.push(piece);
    }
    return files;
}

function deletedAmong(structs: readonly Struct[], deleted: readonly Deleted[]): Deleted[] {
    const spans = new Map<number, { from: number; to: number }>();
    for (const { id: { client, clock }, length } of structs) {
        spans.set(client, { from: spans.get(client)?.from ?? clock, to: clock + length });
    }
    return deleted.flatMap(({ client, from, to }) => {
        const span = spans.get(client);
        const cut = span && { client, from: Math.max(from, span.from), to: Math.min(to, span.to) };
        return cut && cut.from < cut.to ? [cut] : [];
    });
}

function byClient<Entry>(entries: readonly Entry[], client: (entry: Entry) => number): Map<number, Entry[]> {
    const groups = new Map<number, Entry[]>();
    for (const entry of entries) {
        const group = groups.get(client(entry));
        group ? group.push(entry) : groups.set(client(entry), [entry]);
    }
    return groups;
}

/** Version 1 of Yjs's format */
function encode(structs: readonly Struct[], deleted: readonly Deleted[]): Uint8Array {
    const encoder = new Y.UpdateEncoderV1();
    const { restEncoder: rest } = encoder;
    const heads = byClient(structs, ({ id }) => id.client);
    encoding.writeVarUint(rest, heads.size);
    for (const [client, own] of heads) {
        encoding.writeVarUint(rest, own.length);
        encoder.writeClient(client);
        encoding.writeVarUint(rest, own[0]!.id.clock);
        own.forEach((struct) => struct.write(encoder, 0));
    }
    const ranges = byClient(deleted, ({ client }) => client);
    encoding.writeVarUint(rest, ranges.size);
    for (const [client, own] of ranges) {
        encoder.resetDsCurVal();
        encoding.writeVarUint(rest, client);
        encoding.writeVarUint(rest, own.length);
        for (const { from, to } of own) {
            encoder.writeDsClock(from);
            encoder.writeDsLen(to - from);
        }
    }
    return encoder.toUint8Array();
}
