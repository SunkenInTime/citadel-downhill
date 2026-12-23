# Crown Island: how to build a model

A Roblox downhill bike park on one big storybook island: a snowy citadel at the top, pine forest and a
river canyon with a dragon's skeleton in it, an autumn hillside village, a palm beach and harbour at
the bottom. You ride it as a Roblox avatar on a bicycle, fast, doing tricks.

**The look:** refined stylised low poly. Big flat planes, chamfered edges that catch light, chunky
toy-like proportions, saturated friendly colour, gradients and creases painted into the corners.
Think Lonely Mountains: Downhill, Astro Bot scenery and the best-looking Roblox simulators. Exaggerate: roofs
flare and sag, towers taper then swell, walls lean, nothing is a plain box or a plain cone. Every model
needs a clear silhouette at 60 m and two or three well-made details at 5 m. No textures, no text, no
smooth shading, no realistic greeble.

## Rules
- Write one file, `art/kits/<your kit>.js`. Import from `../lib/kit.js`; read it first (it is short).
  Export `default function (out)` which builds every model with `finish(kit, { out, at })` and returns the list, and
  export `views` (contact sheet angles). Lay models out with `at` so none overlap.
- Build with `bash art/run.sh <kit>` from the repo root (Git Bash). About 15 s. It writes
  `artifacts/island/meshes/<Name>.json` and `artifacts/island/shots/<kit>.png`. **Open the PNG and look at it.**
- Metres. +Z up, +Y is the way riders travel, origin on the ground at the model's centre unless stated.
  A rider on a bike is 1.8 m tall. A model's "front" (door, face, sign side) faces -Y, toward an approaching rider.
- Colours only by palette name (`PAL` in kit.js). If you need another, tell me at the end, don't edit kit.js.
- Triangles: small props under 150, trees under 260, houses under 800, hero pieces under 3500. No model over 6 k. No faces
  nobody can see (undersides on the ground, walls inside walls). No coplanar overlapping faces (they flicker): sink or offset by 3 cm.
- Winding must be counter-clockwise from outside: Roblox does not draw backs. Thin flat things (flags, leaves) need both sides.
- Numbers marked **exact** are what the physics rides on. Match them to within 3 cm. Everything else is yours.
- Work only in your own kit file. Do not touch other files, git, or other Baku sessions. Shut your session down when done:
  `/c/Users/shawn/AppData/Local/baku/current/bin/ba.exe --session art-<kit> session.shutdown`.
- Iterate: a first pass is never good enough. Do at least three look-and-improve rounds, judging silhouette, proportion, colour
  separation and "would someone screenshot this". Look at each hero piece on its own, close and far.
- Report back: the model names with triangle counts and sizes, anything that differs from this brief, and palette wishes. Nothing else.
