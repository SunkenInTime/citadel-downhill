#!/usr/bin/env bash
# art/shot.sh name "x,d,y" "x,d,y" [fov]: one Rook frame of the preview, in island metres (d = down the island).
cd "$(dirname "$0")/../artifacts/island"
conv() { awk -F, '{printf "%.1f,%.1f,%.1f", $1*3.2, $3*3.2, -$2*3.2}' <<<"$1"; }
ROOK_CONTENT_DIRS="$(pwd -W)/content" "${ROOK:-/e/w/rook/target/release/rook-player.exe}" preview.rbxlx --run --seconds 2 --camera "$(conv "$2")" --look-at "$(conv "$3")" --fov "${4:-60}" --screenshot "shots/r_$1.png" 2>&1 | grep -v -i "^$" | tail -${LINES_OUT:-3}
