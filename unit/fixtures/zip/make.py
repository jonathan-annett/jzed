"""Part of make.mjs: the zips that Python writes, and the contents hash as
another program computes it. Arguments: the folder with the contents, and
where to write."""
import hashlib, io, json, os, struct, sys, zipfile

source, out = sys.argv[1:]
paths = []
for folder, _, names in os.walk(source):
    paths += [os.path.relpath(os.path.join(folder, name), source) for name in names]


def content(path):
    with open(os.path.join(source, path), "rb") as file:
        return file.read()


# The definition in app/js/zip/contents_hash.ts. Python sorts by code points
digest = hashlib.sha256()
for path in sorted(paths):
    name, data = path.encode(), content(path)
    digest.update(struct.pack(">Q", len(name)) + name + struct.pack(">Q", len(data)) + data)
with open(os.path.join(out, "contents.json"), "w") as file:
    json.dump({"hash": digest.hexdigest(), "paths": sorted(paths)}, file, indent=4)
    file.write("\n")


class Unmarked(zipfile.ZipInfo):
    """A name in `encoding`, without the mark that says UTF-8"""
    encoding = "utf-8"

    def _encodeFilenameFlags(self):
        return self.filename.encode(self.encoding), self.flag_bits & ~0x800


class Dos(Unmarked):
    encoding = "cp437"


class Pipe(io.RawIOBase):
    """Cannot seek, so sizes and checksums come after the data of each file"""
    def __init__(self):
        self.data = b""

    def writable(self):
        return True

    def write(self, data):
        self.data += bytes(data)
        return len(data)


def make(name, order, method, date, info=zipfile.ZipInfo, extra=(), target=None):
    target = target or io.BytesIO()
    with zipfile.ZipFile(target, "w", method) as archive:
        for path, data in [*((path, content(path)) for path in order), *extra]:
            entry = info(path, date)
            entry.compress_type = method
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data)
    with open(os.path.join(out, name), "wb") as file:
        file.write(target.data if isinstance(target, Pipe) else target.getvalue())


make("python-deflated.zip", sorted(paths), zipfile.ZIP_DEFLATED, (1999, 12, 31, 23, 59, 58))
make("python-stored-reversed.zip", sorted(paths, reverse=True), zipfile.ZIP_STORED, (2026, 2, 3, 4, 5, 6))
# As macOS makes them: sizes after the data, names not marked as UTF-8, and its own files beside
make("macos-like.zip", sorted(paths), zipfile.ZIP_DEFLATED, (2020, 1, 1, 0, 0, 0), Unmarked,
     [("__MACOSX/._README.md", b"\0\5\x16\7")], Pipe())
make("dos-names.zip", [], zipfile.ZIP_DEFLATED, (1995, 1, 1, 0, 0, 0), Dos, [("r\u00e9sum\u00e9 \u00bd.txt", b"old")])
make("bzip2.zip", ["README.md"], zipfile.ZIP_BZIP2, (2020, 1, 1, 0, 0, 0))
