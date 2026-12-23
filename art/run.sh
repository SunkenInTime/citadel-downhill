#!/usr/bin/env bash
# art/run.sh <asset file without .js> [session]: build one kit file in Baku and write its meshes and a contact sheet.
set -eo pipefail
root="$(cd "$(dirname "$0")/.." && pwd -W 2>/dev/null || pwd)"
"${BA:-/c/Users/shawn/AppData/Local/baku/current/bin/ba.exe}" --session "${2:-art-$1}" script --timeout_ms 600000 --root "$root" --module_paths "$root" - <<JS
await ba.session.reset({width:1280,height:800,fps:24});
const kit = await import('./art/kits/$1.js');
const list = kit.default('artifacts/island/meshes');
const views = kit.views ?? [{label:'Front',location:[3,-26,9],target:[1.5,0,3],lens:45},{label:'Low',location:[-14,-14,2],target:[1,0,3],lens:40}];
await ba.render.contact_sheet({path:'$root/artifacts/island/shots/$1.png', preset:'scene', views, tile_width: kit.tile ?? 900});
return list;
JS
