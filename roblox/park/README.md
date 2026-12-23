# Crown Island

Steal a dragon's egg from the summit, strap it to your bike and ride it home while its mother chases you. Every trick warms the egg, and the warmer it is the better the dragon that hatches. [DESIGN.md](DESIGN.md) has the rules, the numbers and the reasons.

It is played on one big low-poly island. The physics is the web game's own code, 120 Hz under the race's rules, with its control curves. The camera, the rider's movement and everything that sells the speed are made for this game and for a chunky avatar. The world, the look and the game around it are its own. Riders are the players' own avatars.

```powershell
npm ci; npm --prefix roblox ci
pwsh -NoProfile -File roblox/build/tools.ps1   # Rojo, once
npm --prefix roblox run park                   # artifacts/park/CrownIsland.rbxl, about 3 MB
```

Open the place in Studio and press Play. After a Luau-only change, `node roblox/build/park.mjs --place-only` skips everything else.

Three lines leave the citadel. **Royal Road** winds down the west side past the lake and over a viaduct. **Dragon Run** goes straight over the canyon, through a dragon's skeleton, along the village roofs and off the hill to the harbour. **Cloud Line** is trampolines and hot-air balloons. Each starts beside a nest and ends at the harbour, where eggs hatch, your dragons live and coins are spent. The cable car flies you back up.

A **chain** grows with every trick, bounce, grind, drift and big landing. It only runs down while you roll along doing nothing, and a crash loses it. Banking a chain of n pays n² coins, up to 60. Everybody sees everybody's chain over their head.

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
| `roblox/park/shared/Eggs.luau` | Every number of the egg game: families, grades, warmth, prices |
| `roblox/park/client/Heist.luau` | One rider's side of the egg run. `Mother` is the chase, `Creatures` puts the eggs, babies and mother together from their modelled pieces and moves them, `Joints` is where the pieces meet |
| `roblox/park/server` | Seats riders, relays poses, keeps chains and best times. `Heist` owns the eggs, dragons, coins and purchases; `Save` keeps them |

After changing a kit: `bash art/run.sh <kit>`, then `node art/world/models.mjs --save`. After moving anything on Cloud Line: `node art/world/sky.mjs`, then `node scripts/sim_cloudline.mjs` and `node scripts/sim_island.mjs --coins`.

`node art/world/preview.mjs` and `bash art/shot.sh <name> "x,d,y" "x,d,y"` draw the island in [Rook](https://github.com/AsyncFinn/rook), an open-source Roblox engine, in a few seconds. Rook ignores mesh vertex colours as released, so apply `art/rook-vertex-colours.patch` first. Set `ROOK` to the player.

## Checks

- `node scripts/sim_island.mjs` rides every line headless, fast and slow, under the race's rules. Nothing on a line may crash a rider who keeps to it. If one does, fix the line, not the rules. `node scripts/sim_cloudline.mjs` rides Cloud Line from 72 different starts.
- `pwsh -File roblox/tests/studio.ps1 -Test park -TimeoutSeconds 160` runs two players in Studio.
- `node roblox/tests/save.mjs` runs the save code against a pretend data store.
- `-Test heist` runs two players and one egg: one steals it and crashes, the other picks it up, brings it home and gets paid.
- In Studio, set `Goto` on your Player to `"x y z heading speed"` to start anywhere, or `Auto` to `"easy"`, `"jumps"` or `"sky"` to be ridden down a line. With `Flair` set first, that rider does the tricks the egg asks for. `Crash` crashes, and `Her` reads out what the mother is up to. From the server's side, `Rich` on the Player (`"5000 12 4"`: coins, eggs home, best grade) skips ahead, and `Turn` on the workspace (0 to 7) holds one arrangement of nests still.

A computer loads the whole island in the first few seconds and keeps it. A phone keeps only what is near. Budget: under 200 draw calls and 400k triangles in any view.

Each player's own machine simulates their bike and the server trusts it. The server checks warmth against the clock, and an egg can only be stolen, picked up or hatched by somebody who is there, but a cheat could still ride faster than anybody and pick up coins they never touched. Nothing is sold for Robux, so what they would gain is upgrades, paint and a place on the leaderboard that they did not earn. That has to change before anything is.

Saving needs a published place with data stores on. Without one the game says it is not saving and plays on.
