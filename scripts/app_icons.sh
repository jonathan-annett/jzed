#!/usr/bin/env bash
# Every icon of the editor, scaled down from one artwork file, jZed.png (1254 px,
# round, transparent outside the circle): the icons of the web app manifest
# (app/manifest.webmanifest), the icons of the page and of the picker, and
# favicon.ico. Zed.png and Zed.svg are the artwork of the original Zed, kept for
# the old desktop builds.
# Needs ImageMagick. The results are committed; run by hand if the artwork changes.
set -euo pipefail
cd "$(dirname "$0")/.."
ART=jZed.png
OUT=app/img/app
# -strip and no date chunks: the same input gives the same bytes
options=(-strip -define png:exclude-chunks=date,time)
scaled() {
    convert "$ART" -filter Lanczos -resize "$1x$1" "${options[@]}" "PNG32:$2"
}
for size in 192 512; do
    scaled "$size" "$OUT/icon-$size.png"
done
# Maskable: the round artwork within the safe zone (a circle of 80% of the
# width), on the dark theme's background (#222222), with no transparency
for size in 192 512; do
    inner=$((size * 4 / 5))
    convert -size "${size}x${size}" "xc:#222222" \( "$ART" -filter Lanczos -resize "${inner}x${inner}" \) \
        -gravity center -composite -alpha off "${options[@]}" "PNG24:$OUT/maskable-$size.png"
done
# The page's own: while it waits (128), the tab (16), the picker and title bar (32)
scaled 128 app/Icon.png
scaled 48 app/Icon48.png
scaled 16 app/Icon16.png
scaled 32 app/img/zed-small.png
convert app/Icon16.png app/Icon48.png app/favicon.ico
