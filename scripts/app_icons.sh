#!/usr/bin/env bash
# The icons of the web app manifest (app/manifest.webmanifest), scaled down from
# Zed.png (886 px, the artwork of app/Icon.png). Zed.svg is an older colouring.
# Needs ImageMagick. The results are committed; run by hand if the artwork changes.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=app/img/app
# -strip and no date chunks: the same input gives the same bytes
options=(-strip -define png:exclude-chunks=date,time)
for size in 192 512; do
    convert Zed.png -filter Lanczos -resize "${size}x${size}" "${options[@]}" "PNG32:$OUT/icon-$size.png"
done
# Maskable: the round artwork within the safe zone (a circle of 80% of the
# width), on the dark theme's background (#222222), with no transparency
for size in 192 512; do
    inner=$((size * 4 / 5))
    convert -size "${size}x${size}" "xc:#222222" \( Zed.png -filter Lanczos -resize "${inner}x${inner}" \) \
        -gravity center -composite -alpha off "${options[@]}" "PNG24:$OUT/maskable-$size.png"
done
