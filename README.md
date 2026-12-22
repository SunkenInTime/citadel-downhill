# Citadel Downhill

A downhill bike game that runs in the browser on WebGPU. You ride down an alpine meadow under a fleet of airships. Follow the blue and gold banners toward the white citadel or take the high line along the fortress wall. You pump rollers, grind the ramparts and throw tricks off the crests.

**Play it at [bike.daracloud.uk](https://bike.daracloud.uk).**

Open `/rider.html` on the dev or preview server to inspect the model in its riding pose under studio lights. Choose Head, Rider or With bike, then drag to orbit, pinch or scroll to zoom, and use two fingers or the right mouse button to pan. The game simulates the cape separately.

![A caped rider in an alpine meadow below the white citadel and the cobalt cliff](docs/hero.jpg)

There are five modes. Race puts up to eight riders on one obstacle course. Descent Time Attack is a run to the gatehouse against the clock. Descent Flow Score is the same course scored on lines and tricks. Endless Alpine Flow keeps generating terrain until you stop. Sandbox puts the same bike on an editable practice grid.

The game is written in TypeScript on Three.js (`three/webgpu` with TSL node materials) and built with Vite. Blender scripts generate the scenery, bicycle and riding kit. A custom [Humanoit](https://humanoit.dev/) character rides the bike. All of the audio is real recordings.

## Roblox Studio

The [Roblox Studio port](roblox/README.md) builds a local place from the same downhill courses, rider, sandbox pieces and simulation. The guide covers building the place, testing a ramp edit and riding together in two Studio clients.

## Race

Choose **Race** to join the next public race, or send friends the invite link from the lobby (`?race=CODE`). A race starts when everyone in the room is ready, or 20 seconds after the first rider is. Anyone not ready by then waits for the next one. Bots fill the field to five, so you can also ride alone. The Gauntlet is 2 km and takes 55 to 85 seconds.

- **There is no one line.** The hill is open. At the fork you can hop the gaps, ride over the hill or go round it. In Old Town you can take any street, or stay up on the blue roofs.
- **Parasols** throw you back up. Dive in with **Shift** to go higher. Each bounce in a row without touching down goes higher than the last, and tricks pay on every one.
- **Slam** is a dive onto a downslope. It turns the fall into speed.
- **The needle** is the gold gap between two towers. Threading it gives a boost.
- **Tight bends** have red arrows. Brake and steer to slide round, then let go of the brake for a boost.
- **Lost?** Ride a long way off and you are put back near the course.
- **Red bars** you hop. **Blue bars** you duck. The moving ones pick a side about a second before you arrive.
- **Tricks** pay more than twice the speed they do in the sandbox when you land them clean.
- **Bridges** start falling when the first tyre touches them, for everybody. If yours is gone, take another one, ride through the pit or go round by the bank.
- **Slipstream** a rider in front to save speed, then pull out to pass.
- **R** picks you up and puts you back on the course. **Esc** opens the menu while the race carries on.

Each browser simulates its own bike and sends its pose 20 times a second. The room server in `server/race` keeps the start clock, decides which bridge fell first and records the finishing order. It is a Cloudflare Worker with one Durable Object per room. The first rider in the room also simulates the bots. Bikes pass through each other.

```sh
npm run race:server   # rooms on http://127.0.0.1:8787, proxied by the dev and preview servers
npm run dev           # in a second terminal
npm run race:test     # a headless field on the course, then the room server's rules
node scripts/verify_race.mjs   # two real browsers race start to finish (build to artifacts/race-dist first)
```

`src/world/course/raceTrack.ts` says where the track runs, how wide it is and where it splits. `src/world/course/race.ts` shapes the ground along it and places the obstacles, and `src/world/course/town.ts` builds Old Town. Change the line and the banking, signs, bots and off-track rule follow it. To put races online, deploy the Worker with `npx wrangler deploy -c server/race/wrangler.toml` before the site.

## Sandbox

Choose **Sandbox** at the start gate or add `?park=yard` to the game URL. The bike waits on a flat, one-metre grid. Hold **W** to ride straight up the first ramp. Check your jump distance beside the speedometer. On a phone, drag the left stick up. On a controller, squeeze **RT**. Try tapping **Space** at the yellow lip on your second attempt and compare the jump distance.

- **Grid** (**M**) shows 30 editable practice spots. Ride toward the next row, click a floating label or use **[** and **]** to move between starts. To back up, stop, release **S**, then hold it again. On a controller use **LT** and on a phone pull the stick down.
- **Edit** (**B**) opens a preview of the current obstacle. Swap in any part, including the brake box, adjust the run-up and size, add an obstacle on the approach or hide the surrounding spots. Wall rides need the rightmost column. Red dots predict a straight ride. Blue dots trace up to 12 seconds of your last ride from that start. **Apply & ride** starts a new attempt. **Esc** discards the draft.
- **Retry** (**R**) resets the bike and moving obstacles. **Side view** (**C** or click the left stick) shows how the wheels meet the ground. **½ speed** (**T**) slows the simulation. Use **Copy setup link** to share the layout and settings.
- **Downhill** opens 30 courses and highlights the one related to your practice spot. Pedal to start at 17 m/s. Each course ends at a checkered stripe 410 m downhill. See your time, peak speed and airtime at the finish. Stay in one lane for a session best or mix courses for a free ride.

| Practice spot | Try this | Downhill course |
|---|---|---|
| Tower jump | Roll off the lip and tap **J** in the air. A clean trick adds speed. | Watchmen · `?park=12` |
| Twin rails | Ride onto the blue edge. Tap **D + Space** to transfer right and release steering to land. | Rail Bypass · `?park=15` |
| Broken bridge | Hop from yellow to green. Try crossing on either blue edge. | Broken Causeway · `?park=18` |
| Moving bar | Tap **Space** to hop red or hold **Shift** to duck blue. | Over and Under · `?park=25` |
| Wheelie bumps | Hold **W + J** to wheelie through the bumps or hop the cluster. | Washboard · `?park=26` |
| Skid pad | Steer uphill against the slide. Change tyre grip and compare your braking distance. | Black Ice · `?park=27` |
| Seesaw | Stay on the board to tip it down, then retry and hop at the yellow pivot for air. | Tipping Point · `?park=28` |
| Falling bridge | Outrun the collapse or hop from the third panel. | Falling Road · `?park=29` |
| Cross belt | Countersteer against the arrows. Compare your sideways offset with a hop. | Cross Traffic · `?park=30` |

**Esc** opens and closes the picker while riding. Arrow keys move the selection and Enter starts a ride. On a controller, Menu opens the picker, the left stick or D-pad moves the selection, A confirms, B resumes, X changes tabs and Y returns to the mountain. Practice leaves Descent records and ghosts alone.

The editable pieces live in `src/world/course/yard.ts`. The surfaces in `src/world/course/surfaces.ts` and `src/sim/surfaces.ts` supply the same deck poses to collision, preview and rendering. The longer runs use the builders in `src/world/course/park*.ts`. Each line starts at `(x, z)` with downhill along negative Z. Keep features within 15 m of the centre and leave room to roll out. Run `node scripts/sim_sandbox.mjs` to compare the physical outcomes and follow cues with 100–300 ms reaction delays. Run `node scripts/verify_park.mjs` against a built preview to check the controls, preview, shared layouts, all 60 starts and the return to Descent.

## Controls

| Action | Keyboard | Gamepad |
|---|---|---|
| Pedal (in the air: nose down) | `W` / `↑` | RT |
| Brake (in the air: nose up) | `S` / `↓` | LT |
| Steer and carve (on a rail: carve across and slide) | `A` `D` / `←` `→` | Left stick |
| Power-slide (let go of brake to boost) | `S` + `A`/`D` | LT + left stick |
| Hop (tap pops, hold preloads) | `Space` | A, or pull the right stick down and flick it up |
| Crouch and pump | `Shift` | LB or B, or hold the right stick down |
| Bike trick (+ direction: barspin, tailwhip, tabletop) | `E` | X |
| Spin or flip (+ direction: 360, backflip, frontflip) | `F` | Y |
| Restart | `R` | View |
| Back to the start gate | `Backspace` | D-pad left |
| Camera | `C` | Left stick click |
| Hide HUD | `H` | D-pad right |
| Controls card | `Tab` | |
| Pause | `Esc` | Menu |

Rails are stone slides on a coping as wide as the stone. Land on a parapet where your tyres actually meet it (there is no magnet) and the bike rolls on fast and straight, wherever across the top it came down. `A`/`D` throw the rear sideways into a slide, the same keys that drift on the ground and whip in the air, while the front tyre carves across the stone toward that side. Let go and it snaps back square for a speed boost, or swap keys quickly to fishtail and weave inside the coping. Hold one side and the bike rides off that edge and lands crooked into a whip slide. `W` pedals, `S` brakes and the trick button holds a manual, as on the grass. `Space` hops off the rail and back onto it, or off the end as an end pop; `Space` or the spin button with `A`/`D` hops across to a twin wall. Hold `S` in the air to stay off a rail.

On a phone or tablet the game puts up touch controls as soon as a finger touches the screen. The left thumb gets a stick that appears wherever it lands: up pedals, down brakes, sideways steers, and down with a side is the power-slide. In the air the stick picks the trick's direction, as the keys do. The right thumb has four buttons, Hop, Pump, Trick and Spin, and it can roll from one onto the next without lifting. Restart and the mode list are in the top corner. Android goes fullscreen and landscape when a run starts; an iPhone plays whichever way you hold it. Pressing a key puts the touch controls away.

On the keyboard a live key legend sits above the score for the whole run: Shift, W A S D, Space and the two mouse buttons, each labelled with what it does and lit while you hold it. `Tab` puts it away and brings it back.

Connect a controller and a live Xbox-style pad visualizer appears above the score, showing your sticks, triggers and buttons.

## Browser support

The game needs WebGPU. Current Chrome and Edge on desktop work best. Chrome on Android and Safari on iOS 26 have WebGPU too, and a recent phone is needed to hold a good frame rate. Safari and Firefox have shipped WebGPU on some platforms, and results there vary. Without WebGPU the page shows a message instead of the game.

## Running it locally

You need Node 20.19+ or 22.12+.

```sh
npm install
npm run dev        # dev server at http://localhost:5173
npm run build      # type-check and build to dist/
npm run preview    # serve dist/ at http://localhost:4173
```

`npm run verify` serves `dist/` in headless Edge, captures four posed shots, rides a few seconds of scripted input, and fails if the backend isn't WebGPU or anything logs a console, page, WebGPU or asset error. It doesn't build, so run `npm run build` first. It expects Edge at the default Windows path; set `EDGE_PATH` to point it elsewhere.

## Project layout

```
src/
  app/        game loop, modes, save data
  net/        race protocol and room connection
  sim/        fixed-step rider physics, tricks, grinding, cape cloth
  world/      course layout, heightfield terrain, Endless generation
  render/     WebGPU renderer, TSL materials, camera, post-processing
  audio/      sample playback and mixing (recordings only, no synthesis)
  input/      keyboard, mouse, gamepad and touch
  ui/         HUD, touch controls and the pad visualizer
  config/     tuning and look constants
  debug/      posed shots and telemetry for the verify scripts
public/assets/
  models/     game-ready .glb files
  audio/      CC0 recordings, manifest.json, CREDITS.md
  impostors/  baked pine impostor atlas
  cumulus.webp  cloud panorama with baked sunlight and shade
blender/      Python generators for the landscape, architecture and rider (Blender 5.x)
server/race/  room server for races (Cloudflare Worker)
scripts/      verification, capture and asset generators
docs/         design, shader and visual direction notes
SPEC.md       shared contract: units, axes, asset names
```

The `.glb` files in `public/assets/models/` are the shipped output, so you don't need Blender to play or change the game. The Blender scripts need inputs that aren't in this repository: a CC0 base body mesh for the rider, CC0 texture scans from Poly Haven, and reference crops. Each script reads those paths from environment variables (`IR_REFERENCE_DIR` and others named at the top of each file). The `.blend` files, intermediate exports and review renders are git-ignored.

The Blender rider script produces the original fitting rig. The shipped `rider_bike.glb` adds the [Humanoit rider](docs/rider.jpg), with a custom face, arms, eyes and pinned bun. The gloves retain the original hand grip. The web game and Studio both use this fitted asset. Keep the vertex colours on the portrait and hair when re-exporting.

To rebuild the airship, run `node scripts/build_skyship.mjs`. The hull, rigging, cabin and pennants share one mesh. The shader uses the UVs to move just the pennants. To bake the cloud panorama, run `node scripts/build_cumulus.mjs` with FFmpeg and its libwebp encoder on your path. Neither step is needed to play.

## Audio

Every world and bike sound is a CC0 recording from Freesound or Wikimedia Commons. [CREDITS.md](public/assets/audio/CREDITS.md) lists each one with its author, source and edit.

The live site also plays a commercial UI sound pack that can't be redistributed, so it isn't in this repository. A fresh clone plays with UI sounds silent. To add your own, see [public/assets/audio/ui/README.md](public/assets/audio/ui/README.md).

## License

The code and original Blender models are under the [MIT License](LICENSE). The modified Epic character geometry in `rider_bike.glb` is licensed only under the [Unreal Engine agreement included with the rider](public/assets/models/rider-license.txt). Include that notice when sharing the model or a Studio build. The audio recordings are CC0, as listed in [CREDITS.md](public/assets/audio/CREDITS.md).
