# Citadel Downhill in Roblox Studio

Open `Citadel-Downhill.rbxl` in a current Roblox Studio and press **Play**. The first load builds the valley on the client. You should see the white citadel, the rider and a four-choice start menu. Choose **Descent · Time Attack** for the mountain or **Sandbox** to start in front of a jump.

## Try a change

In Sandbox, hold **W** through the first ramp. Note the jump distance when you land. Press **R** to return to the ramp before you press **B**. Otherwise, you can roll into the next spot and edit that obstacle. Raise **Lip height** from 3 m to 4.4 m, choose **Apply & ride** and pedal again. Then try **T** for half speed or **C** to watch the wheels from the side. **M** opens the 30 editable starts and the 30 longer practice runs. **R** resets the moving pieces along with the bike.

| Action | Keyboard and mouse | Controller |
| --- | --- | --- |
| Pedal, brake and reverse | W and S | RT and LT |
| Steer | A and D | Left stick |
| Pump | Shift | LB |
| Preload, then release to hop | Space | A |
| Manual or bike trick | Left click or J | X |
| Spin or flip | Right click or K plus direction | Y plus direction |
| Retry | R | View |
| Change camera or hide HUD | C or H | Click left or right stick |
| Sandbox map, edit or slow motion | M, B or T | D-pad up, RB or D-pad down |
| Next practice start | ] | D-pad right |
| Return to title | P | D-pad left |

On the mountain, hold **Space** for a quarter second on the approach, release, then tap **J** in the air to try an X-Up. Let go of the directional keys before starting the trick. Watch the trick name switch to a landing grade and points as the wheels touch down. To practise a slide, build speed, steer and brake together, then release the brake. The bar below **Drift** shows the charge and the next readout gives the speed you gained.

Use **Tab** for the guide, **N** for sound and **G** for the ghost. On touch screens drag on the lower left to ride and use the buttons on the right. Roblox keeps its own menu on Escape. Course edits, personal bests and ghosts last for this session. Time Attack locks the clock at the gatehouse. Keep riding during the camera move. Select **Ride again** to chase your fastest ghost.

## Ride together

Start **Server & Clients** with two clients in [Studio's test controls](https://create.roblox.com/docs/studio/testing-modes). Start a ride on the first client. Open **Riders** with **V** on the other client and select the first rider to join their course. Line up for a shared countdown. Joining a custom layout preserves the visitor's own setup.

The server checks and relays course and start messages. Nearby riders exchange visual poses at 18 Hz. The bikes pass through one another. Each client runs its own physics, scores and stopwatch. This is a local multiplayer playtest with no persistent rankings.

## Hear the recordings

The place starts with built-in sound cues. To use the original bike and valley mix, extract the playtest ZIP. In **Edit** mode run this in Studio's Command Bar before pressing Play.

```lua
require(game.ServerStorage.PreviewAudio)()
```

Select all the Ogg files in `StudioAudio`. The helper holds the files for this Studio session using temporary IDs. Discard the local changes when closing. The ZIP includes the [CC0 recordings and credits](../public/assets/audio/CREDITS.md). It leaves out the licensed web interface samples.

## Build from source

Use Node 24, npm, Rojo 7.7.1 and Luau 0.750. Python 3 is used only to assemble the private ZIP. Run these commands at the **repository root**. The PowerShell installer checks the two Windows x64 tool archives against pinned SHA-256 digests and extracts them under `artifacts/roblox/tools`.

```powershell
npm ci
npm --prefix roblox ci
pwsh -NoProfile -File roblox/build/tools.ps1
npm --prefix roblox run build
```

On another platform, put [Rojo](https://github.com/rojo-rbx/rojo/releases) and [Luau](https://github.com/luau-lang/luau/releases) on the path or set `ROJO` and `LUAU` to the executables. Skip the Windows installer. The build produces `artifacts/roblox/Citadel-Downhill.rbxl`.

* After a Luau-only change, `npm --prefix roblox run place` reuses the generated geometry and engine.
* After a web, asset or exporter change, run the full build again. Close and reopen the place to pick up the build.
* `npm --prefix roblox run bundle` rebuilds and creates `artifacts/roblox/share/Citadel-Downhill-Studio.zip`. The packer checks the recording licenses and verifies the archived place.

## Check a ride

```powershell
npm --prefix roblox test
node roblox/tests/stone.mjs
pwsh -NoProfile -File roblox/tests/studio.ps1 -Test smoke -TimeoutSeconds 340
pwsh -NoProfile -File roblox/tests/studio.ps1 -Test multiplayer
pwsh -NoProfile -File roblox/tests/studio.ps1 -Test benchmark
pwsh -NoProfile -File roblox/tests/studio.ps1 -Test descent
pwsh -NoProfile -File roblox/tests/studio.ps1 -Test endurance
```

The first command compares Luau with the web simulation, including the camera, coach, events, trick chains, landing grades, scoring and cloth. It also checks the heights, ground cover and light at the leading edge of the moving Endless course. After a full build, `stone.mjs` compares the packed meshes to the original GLBs. It checks the arch texture coordinates, sunlight on each gate orientation and the grass along each shadow. The five Studio commands require the full build and a signed-in Windows Studio. Set `ROBLOX_STUDIO` to a specific Studio executable to override discovery. Each command runs in a fresh local place. Run them one at a time.

* **smoke** compares six complete terrain buffers to the web generator by SHA-256. It checks the menus, all 30 editable starts, all 30 practice lines, a measured ramp edit, a retry against the ghost and the three mountain modes. It reads back the ground mesh and checks the drift charge, speed gained and tyre path through a drift and a hop. It also checks moving pennants, waterfalls, material maps, the sky and sun, flower exposure, ground tiles and how the cape attaches to the shirt. Shadow checks cover the openings in both wheels, takeoff, the folding bar and the overlap between neighbouring stone shadows.
* **multiplayer** starts a server with two clients. Both players ride the host's edited ramp after the same countdown. It checks both bikes jump, each player sees the other rider's moving shadow and the guest can return to their own layout.
* **benchmark** pedals for 16 seconds and reports the frame distribution, start times, streamed terrain backlog and time spent in each callback. Check the slow frames as well as the average. Compare runs on the same desktop with similar load. If Studio throttles its renderer while riding, the script reports the overlap and keeps all frames in the result.
* **descent** uses the regular analog steering input to ride all the way to the arch. It checks the crossing time, medal, replay and 2.6 seconds of follow-through under the arch.
* **endurance** rides past 2 km of generated terrain, compares mesh vertices across the join between the track and its far hills as old rows are recycled, and restarts from the original starting line.

For visual checks, use the [Studio MCP server](https://create.roblox.com/docs/studio/mcp) to open the local place, start Play, send inputs and capture the game viewport. Compare the same course, aspect ratio and point in a ride. On the first descent, check the meadow at 2 seconds, first arches at 9 seconds, transition into shade at 16 seconds and the wall and waterfall at 30 seconds. Record an uninterrupted ride as well. Step through the frames as the rider passes the first arches. Check that the collar stays against the shirt, the rider stays the same distance from the camera and the wheel tracks meet the ground. A screenshot taken after stopping can miss a delayed skin update.

## Where to change things

| Area | Source |
| --- | --- |
| Physics, obstacle definitions, courses and coach | [Web simulation](../src/sim), [course generators](../src/world/course) and [coach](../src/ui/PracticeCoach.ts) |
| TypeScript to Luau conversion and JavaScript compatibility | [compile.mjs](build/compile.mjs) and [Compat.luau](build/Compat.luau) |
| Baked heights, surfaces, models, sky, light and UI art | [Exporters](build) |
| Ride loop, camera, controls, screen layout and audio graph | [Client](src/client) |
| Shared starts and nearby riders | [Server](src/server) and [payload definitions](src/shared) |

The simulation, level data and camera use metres. [Units.luau](src/client/Units.luau) maps eight metres to one stud, bringing the distant skyline inside the draw distance. The build packs the source meshes and heightfields into the place. The client creates the 3D scene with editable meshes and images, converts fixed geometry to local content and reuses the movable pieces.

### How the valley is drawn

* [Scene](src/client/Scene.luau) lines up the Studio sun with the web light direction. The [sky exporter](build/sky.mjs) bakes six faces from the original sky. Five layers of mountain geometry keep their parallax as you descend.
* [Models](build/models.mjs) exports the rider, bike, hair and scenery with their surface normals, UVs and joint weights. [Finish](src/client/Finish.luau) shares texture maps across copies of the same material. [Cape](src/client/Cape.luau) pins the top edge to points on the skinned shirt and interpolates the fabric between cloth particles.
* The gateway, aqueduct and ramp have [baked stone lighting](build/lightmap.mjs). The exporter unwraps the carvings and samples the web game's stone colours, sunlight and local occlusion. Each gate uses one of four bakes chosen by its angle to the sun. If the lighting image won't fit in Studio's memory budget, the same mesh uses sunlight and shade stored at each vertex. [Regalia](src/client/Regalia.luau) moves the suspended cloth independently of the stone.
* [Structures](src/client/Structures.luau) keeps the same stone models across the valley. [Limestone](build/limestone.mjs) adds vertices where the light changes across the distant city. [Aerial](src/client/Aerial.luau) adjusts the colour of the city, cliffs and walls as you approach. Rebuild the place after changing the meshes, light direction or material maps.
* [Blades](src/client/Blades.luau) grows the grass and flowers from meshes. The grass bends with the wind and the tyres. [CloudShade](src/client/CloudShade.luau) moves the light over the ground. [Shutter](src/client/Shutter.luau) projects the movement of each group of stems across the frame and [Exposure](src/client/Exposure.luau) softens the moving edges. The rider stays sharp and turning in place leaves the grass still.
* [TileGrid](src/client/TileGrid.luau) snapshots the same surface the wheels run on. At the approach to the city, the course map sends each triangle to either the meadow or the limestone. The [stone texture](build/surfaces.mjs) takes its grain from the fortress walls.
* [Flocks](src/client/Flocks.luau) draws the original wing poses in groups of 50, including the birds circling the city. Studio only needs to update groups with birds in view. The [waterfalls](src/client/Ledges.luau) move their foam down the cliff independently of the camera.
* Studio draws the scene with its own lighting and post effects. The sky, surface maps and moving grass approximate the browser shaders. Individual plants, the shape of the streaks and the falloff of shadows differ. Detail also depends on the local graphics setting.

### Where shadows come from

At the scale of the valley, a bike spans a fraction of a stud. Keep Studio's sun and global shadows enabled. Three layers add the small details that disappear at that scale.

* **Bikes.** [The exporter](build/caster.mjs) makes a low-poly copy of the rider from the original joint weights. [SunMask](src/client/SunMask.luau) projects the moving limbs, rims, frame and cape onto one sheet shared by six bikes. [Silhouette](src/client/Silhouette.luau) traces the light to the terrain and clips a second copy against a ramp or deck. [Shadow](src/client/Shadow.luau) adds a contact patch for each tyre touching the surface.
* **The Descent.** [Sunlight](build/sunlight.mjs) projects the placed stone meshes onto the course. Each nearby ground tile carries a detailed shadow with a border shared with its neighbours. Short blades at the edges of the arches' shadows use the same ground heights and light as the tiles. The moving meadow and riders sample that light at lower resolution. Rebuild the place after changing the sun direction, structures or terrain. Endless keeps using the streamed course's shade data.
* **Sandbox.** [YardShade](src/client/YardShade.luau) draws the shadows of the current layout as it loads, including edits. [MovingShade](src/client/MovingShade.luau) follows moving and folding obstacles during the ride.

This build runs locally. Before testing a published experience, check Roblox's [mesh and image requirements](https://create.roblox.com/docs/reference/engine/classes/EditableMesh), recording permissions, replication size and device memory limits. Session-local recording IDs cannot be used as published sound assets.
