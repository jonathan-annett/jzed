/** The `Content-Type` of a served file, by the extension of its name. */
import oldTypes from "../lib/mime_types.js";

/** What the table of 2015 lacks, or has under a name that browsers no longer take. */
const TYPES: Readonly<Record<string, string>> = {
    ...oldTypes,
    aac: "audio/aac",
    apng: "image/apng",
    avif: "image/avif",
    csv: "text/csv",
    flac: "audio/flac",
    geojson: "application/geo+json",
    glb: "model/gltf-binary",
    gltf: "model/gltf+json",
    ico: "image/x-icon",
    jfif: "image/jpeg",
    js: "text/javascript",
    json: "application/json",
    json5: "text/plain",
    jsonld: "application/ld+json",
    jsx: "text/plain",
    less: "text/plain",
    m4a: "audio/mp4",
    m4v: "video/mp4",
    map: "application/json",
    md: "text/markdown",
    mjs: "text/javascript",
    mp3: "audio/mpeg",
    mp4: "video/mp4",
    oga: "audio/ogg",
    ogg: "audio/ogg",
    ogv: "video/ogg",
    opus: "audio/ogg",
    otf: "font/otf",
    rss: "application/rss+xml",
    atom: "application/atom+xml",
    scss: "text/plain",
    toml: "text/plain",
    ts: "text/plain",
    tsx: "text/plain",
    ttf: "font/ttf",
    vtt: "text/vtt",
    wasm: "application/wasm",
    wav: "audio/wav",
    weba: "audio/webm",
    webm: "video/webm",
    webmanifest: "application/manifest+json",
    webp: "image/webp",
    woff: "font/woff",
    woff2: "font/woff2",
    xhtml: "application/xhtml+xml",
    xml: "application/xml",
    yaml: "text/plain",
    yml: "text/plain"
};

/** Types whose files are text although their name does not say so. */
const TEXT = /^(text\/|application\/(json|xml|javascript|(.+\+)?(json|xml)$)|image\/svg\+xml$)/;

/**
 * The type for a file of this name. `text`: it is known to be text, as an open
 * document is, so a name that says nothing means plain text. The editor keeps
 * all text as UTF-8.
 */
export function contentTypeOf(path: string, text = false): string {
    const extension = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase() ?? "";
    const type = Object.hasOwn(TYPES, extension) ? TYPES[extension]! : text ? "text/plain" : "application/octet-stream";
    return TEXT.test(type) ? type + "; charset=utf-8" : type;
}
