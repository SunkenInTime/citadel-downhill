# Bike Park

A Roblox-native free-ride park. It uses the same 120 Hz bike physics as the web game and nothing else from it: the world is plain parts, the riders are the players' own avatars, and the place file is about 0.3 MB.

```powershell
npm ci; npm --prefix roblox ci
pwsh -NoProfile -File roblox/build/tools.ps1   # Rojo, once
npm --prefix roblox run park                   # artifacts/park/BikePark.rbxl
```

Open the place in Studio and press Play. After a Luau-only change, `node roblox/build/park.mjs --place-only` skips the physics.

Three lines leave the tower. **Easy** is a wide road with guard rails. **Jumps** clears if you hold the pedal, and a trampoline catches you if you come up short. **Sky** is rails and trampolines. A lift in the plaza takes you back up.

A **chain** grows with every trick, bounce, grind, drift and big landing. It only runs down while you roll along doing nothing, and a crash loses it. Banking a chain of n pays n² coins. Everybody sees everybody's chain over their head.

| File | What it does |
| --- | --- |
| `src/world/course/bikePark.ts` | The layout, in metres. The physics and the parts are both built from it |
| `shared/World.luau` | Turns the layout into parts |
| `client/Rig.luau` | The bike, and the avatar held to it with IKControls |
| `client/Ride.luau` | Steps the physics, the camera, checkpoints and lifts |
| `client/Input.luau` | Keyboard, gamepad and touch through the Input Action System |
| `client/Chain.luau`, `client/Hud.luau` | The chain and what it shows |
| `server/init.server.luau` | Builds the park, relays poses, keeps chains and coins |

`node scripts/sim_bikepark.mjs` rides every line headless. `pwsh -File roblox/tests/studio.ps1 -Test park -TimeoutSeconds 150` runs two players in Studio. In Studio, set the attribute `Goto` on your Player to `"x y z heading speed"` to start from anywhere.

Each player's own machine simulates their bike and the server trusts it, so chains and coins can be faked. That has to change before coins buy anything.
