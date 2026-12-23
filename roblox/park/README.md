# Crown Island

A Roblox bike park on one big low-poly island. The physics is the web game's own code, 120 Hz under the race's rules, with its control curves. The camera, the rider's movement and everything that sells the speed are made for this game and for a chunky avatar. The world, the look and the game around it are its own. Riders are the players' own avatars.

```powershell
npm ci; npm --prefix roblox ci
pwsh -NoProfile -File roblox/build/tools.ps1   # Rojo, once
npm --prefix roblox run park                   # artifacts/park/CrownIsland.rbxl, about 3 MB
```

Open the place in Studio and press Play. After a Luau-only change, `node roblox/build/park.mjs --place-only` skips everything else.

Three lines leave the citadel. **Royal Road** winds down the west side past the lake and over a viaduct. **Dragon Run** goes straight over the canyon, through a dragon's skeleton, along the village roofs and off the hill to the harbour. **Cloud Line** is trampolines and hot-air balloons. Each is timed from its gate to the finish arch, coins lie along the way, and the cable car at the harbour flies you back up.

A **chain** grows with every trick, bounce, grind, drift and big landing. It only runs down while you roll along doing nothing, and a crash loses it. Banking a chain of n pays n² coins. Everybody sees everybody's chain over their head.

## How it is made

| Where | What |
| --- | --- |
| `art/kits/*.js` | The models, in Baku (Blender scripted in JavaScript). `art/BRIEF.md` is the style guide |
| `art/lib/kit.js` | The shared look: flat facets, light chamfers, gradients and creases painted into the corners |
| `art/models.zst` | The finished models, so building the game does not need Baku |
| `art/world/plan.mjs` | Where everything on the island is |
| `art/world/terrain.mjs` | The ground. The tyres ride the triangles you see, with the creases rounded off by a few centimetres (`rounded`): a hard crease throws the bike at speed |
| `art/world/course.mjs`, `sky.mjs` | Ramps, roofs, bridges, rails. `sky.mjs` flies a rider and hangs each balloon where they land |
| `art/world/pack.mjs` | Packs all of it into the place. Nothing is uploaded to Roblox |
| `art/world/detail.mjs` | What makes speed visible: ruts and chips on the trails, tufts and stakes at their edges, the paths to the gates |
| `src/world/course/island.ts` | Turns the packed numbers into a course the physics can ride |
| `roblox/park/client` | Loading, scenery, input, runs, effects, sound. `ChaseCam` is the camera, `Rig` moves the bike and decides the rider's pose, `Body` puts that pose on any R15 avatar |
| `roblox/park/server` | Seats riders, relays poses, keeps chains, coins and best times |

After changing a kit: `bash art/run.sh <kit>`, then `node art/world/models.mjs --save`. After moving anything on Cloud Line: `node art/world/sky.mjs`, then `node scripts/sim_island.mjs --coins`.

`node art/world/preview.mjs` and `bash art/shot.sh <name> "x,d,y" "x,d,y"` draw the island in [Rook](https://github.com/AsyncFinn/rook), an open-source Roblox engine, in a few seconds. Rook ignores mesh vertex colours as released, so apply `art/rook-vertex-colours.patch` first. Set `ROOK` to the player.

## Checks

- `node scripts/sim_island.mjs` rides every line headless, fast and slow, under the race's rules. Nothing on a line may crash a rider who keeps to it. If one does, fix the line, not the rules.
- `pwsh -File roblox/tests/studio.ps1 -Test park -TimeoutSeconds 160` runs two players in Studio.
- In Studio, set `Goto` on your Player to `"x y z heading speed"` to start anywhere, or `Auto` to `"easy"`, `"jumps"` or `"sky"` to be ridden down a line.

A computer loads the whole island in the first few seconds and keeps it. A phone keeps only what is near. Budget: under 200 draw calls and 400k triangles in any view.

Each player's own machine simulates their bike and the server trusts it, so chains, coins and times can be faked. That has to change before coins buy anything.
