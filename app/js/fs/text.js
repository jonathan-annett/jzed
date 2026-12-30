/**
 * UTF-8 conversions for the filesystem backends. Decoding is strict: content
 * that is not UTF-8 is an error (a TypeError), never text with replacement
 * characters, which a later save would write back over the file.
 */
var decoder = new TextDecoder("utf-8", {
    fatal: true
});

export function decodeUtf8(bytes) {
    return decoder.decode(bytes);
}
