/**
 * SHA-256 (FIPS 180-4) that takes its input in pieces. The browser's own
 * `crypto.subtle.digest` wants all of it at once, so hashing a project with it
 * would mean a second copy of the whole project in memory.
 */

/** The first 32 bits of the fractional part of `root` of the first `count` primes */
function primeRoots(count: number, root: (n: number) => number): Uint32Array {
    const found = new Uint32Array(count);
    for (let n = 2, i = 0; i < count; n++) {
        let prime = true;
        for (let d = 2; d * d <= n; d++) {
            prime &&= n % d !== 0;
        }
        if (prime) {
            const value = root(n);
            found[i++] = (value - Math.floor(value)) * 2 ** 32;
        }
    }
    return found;
}

const K = primeRoots(64, Math.cbrt);
const START = primeRoots(8, Math.sqrt);

export class Sha256 {
    private readonly state = START.slice();
    private readonly words = new Uint32Array(64);
    /** The block being filled */
    private readonly block = new Uint8Array(64);
    private filled = 0;
    private length = 0;

    update(data: Uint8Array): this {
        this.length += data.length;
        let at = 0;
        if (this.filled) {
            at = Math.min(64 - this.filled, data.length);
            this.block.set(data.subarray(0, at), this.filled);
            this.filled += at;
            if (this.filled < 64) {
                return this;
            }
            this.compress(this.block, 0);
            this.filled = 0;
        }
        for (; at + 64 <= data.length; at += 64) {
            this.compress(data, at);
        }
        this.block.set(data.subarray(at));
        this.filled = data.length - at;
        return this;
    }

    /** The hash in lower-case hex. Ends the use of this object. */
    digest(): string {
        const bits = this.length * 8;
        const end = new Uint8Array((this.filled < 56 ? 64 : 128) - this.filled);
        end[0] = 0x80;
        const view = new DataView(end.buffer);
        view.setUint32(end.length - 8, Math.floor(bits / 2 ** 32));
        view.setUint32(end.length - 4, bits >>> 0);
        this.update(end);
        return [...this.state].map((word) => word.toString(16).padStart(8, "0")).join("");
    }

    private compress(data: Uint8Array, at: number): void {
        const w = this.words;
        for (let i = 0; i < 16; i++, at += 4) {
            w[i] = data[at]! << 24 | data[at + 1]! << 16 | data[at + 2]! << 8 | data[at + 3]!;
        }
        for (let i = 16; i < 64; i++) {
            const x = w[i - 15]!;
            const y = w[i - 2]!;
            w[i] = w[i - 16]! + w[i - 7]! +
                ((x >>> 7 | x << 25) ^ (x >>> 18 | x << 14) ^ x >>> 3) +
                ((y >>> 17 | y << 15) ^ (y >>> 19 | y << 13) ^ y >>> 10);
        }
        const s = this.state;
        let a = s[0]! | 0, b = s[1]! | 0, c = s[2]! | 0, d = s[3]! | 0;
        let e = s[4]! | 0, f = s[5]! | 0, g = s[6]! | 0, h = s[7]! | 0;
        for (let i = 0; i < 64; i++) {
            const t1 = h + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) +
                (e & f ^ ~e & g) + K[i]! + w[i]! | 0;
            const t2 = ((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) + (a & b ^ a & c ^ b & c) | 0;
            h = g; g = f; f = e; e = d + t1 | 0;
            d = c; c = b; b = a; a = t1 + t2 | 0;
        }
        s[0]! += a; s[1]! += b; s[2]! += c; s[3]! += d;
        s[4]! += e; s[5]! += f; s[6]! += g; s[7]! += h;
    }
}
