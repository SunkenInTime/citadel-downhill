local boot = os.clock()
local Players, RunService, UIS, RS = game:GetService("Players"), game:GetService("RunService"), game:GetService("UserInputService"), game:GetService("ReplicatedStorage")
local Park, Engine = RS:WaitForChild("Park"), RS:WaitForChild("Engine")
local Net = Park:WaitForChild("Net")
local Units, Pose = require(Park.Units), require(Park.Pose)
local Data, Meshes, World, Input, Rig, Ride, Chain, Hud, Runs, Effects, Audio = require(script.Data), require(script.Meshes), require(script.World), require(script.Input), require(script.Rig),
	require(script.Ride), require(script.Chain), require(script.Hud), require(script.Runs), require(script.Effects), require(script.Audio)
local Heist, Eggs = require(script.Heist), require(Park.Eggs)
local state = require(Engine.sim.RiderState)
local me, S = Players.LocalPlayer, Units.studs
local cam = workspace.CurrentCamera

-- ---- build the island
local began = os.clock()
local hud = Hud.new(me)
cam.CameraType = Enum.CameraType.Scriptable
-- The game brings its own touch buttons.
game:GetService("GuiService").TouchControlsEnabled = false
local data = Data.world()
local spec = data.course
local heights = require(Engine.Compat).Float32Array(spec.nx * spec.nz)
Data.heights(spec.nx, spec.nz, heights.data)
hud:progress(0.05)
local t1, frames, slow = os.clock(), 0, 0
local counting = RunService.Heartbeat:Connect(function(dt) frames += 1; slow = math.max(slow, dt) end)
local course = require(Engine.world.course.island):loadIsland(spec, heights)
task.wait()
Meshes.load(Data.bytes("Mesh"), data.meshes, data.first, function(k) hud:progress(0.05 + k * 0.85) end)
local t2 = os.clock()
counting:Disconnect()
local world = World.build(data, function() task.wait() end)
hud:progress(0.95)
local top = spec.start
cam.CFrame = CFrame.new(Units.at(top.x, top.y + 4, top.z + 7))
world:stream(cam.CFrame.Position, true)
world.root.Parent = workspace
hud:progress(1)

-- ---- ride it
local input = Input.new(hud.play)
local ride = Ride.new({ course = course, top = top, lifts = { { x = -30, z = -1012, r = 5 }, { x = 34, z = -1012, r = 5 } } }, input)
local chain = Chain.new(Net:WaitForChild("Chain"))
local stream = Net:WaitForChild("Pose")
local runs, effects, audio = Runs.new(data, world, Net:WaitForChild("Score")), Effects.new(), Audio.new()
local lift = nil

chain.onLink = function(n, what) hud:link(n, what) end
chain.onEnd = function(n, landed) hud:finish(n, landed); if landed and n > 1 then audio:chime(2); runs.coins += Eggs.chain(n); hud:coin(runs.coins) end end
local heist
ride.onEvent = function(e, s)
	chain:event(e, s)
	audio:event(e, s)
	if heist then heist:event(e, s) end
	if e.type == "land" then
		if (e.impact or 0) > 2 then effects:land(s, math.clamp((e.impact - 2) / 13, 0, 1)) end
	elseif e.type == "bounce" then effects:bounce(s)
	elseif e.type == "boost" then effects:boost(s) end
end
ride.onSplash = function(x, y, z) effects:splashAt(Units.at(x, y, z)); audio:splash(); chain:finish(false); if heist then heist:moved("splash", ride.s) end end
runs.onStart = function(id, name) hud:clear(); audio:chime(1) end
runs.onFinish = function(id, name, took, best, coins)
	local function say() hud:result(name, Units.lines[id], took, best, coins) end
	-- With an egg aboard, the egg goes first and the time is told after.
	if heist and heist.egg then heist.after = say return end
	say()
	effects:confetti(ride.s)
	audio:chime(4)
end
runs.onCoin = function(n, at) hud:coin(n); if heist then heist:earned(n) end; effects:coin(at); audio:coin() end
-- The lift is a flight back up the cable: the best view of the island there is.
ride.onLift = function()
	if lift or (heist and heist.state ~= "free") then return end
	chain:finish(true)
	lift = { t = 0 }
	hud:shout("Going up!")
end

local items = require(Engine.world.course.parkItems):parkItems(course)

local keys = { [Enum.PreferredInput.KeyboardAndMouse] = "W pedal    A D steer    S brake    Space hop\nShift crouch    Click trick    Right click + W S flip    R reset",
	[Enum.PreferredInput.Gamepad] = "RT pedal    LT brake    A hop\nB crouch    X trick    Y + stick flip" }
local onTouch = false
local function hint()
	local touch = UIS.PreferredInput == Enum.PreferredInput.Touch
	onTouch = touch
	hud:place(touch, keys[UIS.PreferredInput])
	-- Phones draw a little less far.
	World.scale, World.keep = if touch then 0.7 else 1, not touch
end
UIS:GetPropertyChangedSignal("PreferredInput"):Connect(hint)
hint()

local rigs = {}
local function add(player)
	if rigs[player] then return end
	local r = { rig = Rig.new(player), samples = {}, draw = state:emptySnapshot() }
	-- Two channels the physics does not have. Blending only fills in what is already there.
	r.draw.bobTarget, r.draw.bailTime = 0, 0
	rigs[player] = r
	local function on(c) task.spawn(function() r.rig:attach(c) end) end
	player.CharacterAdded:Connect(on)
	if player.Character then on(player.Character) end
end
Players.PlayerAdded:Connect(add)
RunService.PreSimulation:Connect(function() for _, r in rigs do r.rig:apply() end end)
for _, p in Players:GetPlayers() do add(p) end
Players.PlayerRemoving:Connect(function(p) if rigs[p] then rigs[p].rig:destroy(); rigs[p] = nil end end)
stream.OnClientEvent:Connect(function(player, at, packet)
	local r = rigs[player]
	if not r then return end
	table.insert(r.samples, { t = at, s = Pose.unpack(packet) })
	if #r.samples > 20 then table.remove(r.samples, 1) end
end)

heist = Heist.new({ course = course, paths = data.paths, ride = ride, input = input, hud = hud, effects = effects, audio = audio, remote = Net:WaitForChild("Egg"), me = me, rigs = rigs })
heist.onCoins = function(n) runs.coins = n; hud:coin(n) end

-- In Studio only: set Goto to "x y z heading speed" on yourself to start from anywhere on the island.
if RunService:IsStudio() then
	me:GetAttributeChangedSignal("Goto"):Connect(function()
		local n = {}
		for v in string.gmatch(me:GetAttribute("Goto") or "", "%S+") do table.insert(n, tonumber(v)) end
		if #n < 4 then return end
		ride:place({ x = n[1], y = n[2], z = n[3], heading = n[4] })
		local v = n[5] or 0
		ride.s.started, ride.s.speed = true, v
		ride.s.vx, ride.s.vz = -math.sin(n[4]) * v, -math.cos(n[4]) * v
	end)
	me:GetAttributeChangedSignal("Auto"):Connect(function()
		local id = me:GetAttribute("Auto")
		if not id or id == "" then ride.auto = nil return end
		ride:place({ x = ({ easy = -20, jumps = 0, sky = 32 })[id], y = 200, z = -16, heading = 0 })
		ride.auto = require(script.Auto)(id, data, if me:GetAttribute("Flair") then function() return heist.craving and heist.craving.trick, heist.mother:alarm() end else nil)
	end)
	me:GetAttributeChangedSignal("Crash"):Connect(function() if me:GetAttribute("Crash") then require(Engine.sim.step):doBail(ride.s, ride.ctx, "test") end end)
	me:SetAttribute("LoadParts", string.format("began %.1f unpack %.1f meshes %.1f (%d frames, worst %d ms) scenery %.1f", began - boot, t1 - began, t2 - t1, frames, slow * 1000, os.clock() - t2))
	me:SetAttribute("LoadSeconds", os.clock() - began)
end

local function rideLift(dt)
	lift.t += dt / 5.2
	local k = lift.t * lift.t * (3 - 2 * lift.t)
	local at, along = world:cable(math.min(k, 1))
	local want = CFrame.lookAlong(at + Vector3.new(0, 9, 0) - Vector3.new(along.X, 0, along.Z) * 14, Vector3.new(along.X, along.Y - 0.12, along.Z))
	cam.CFrame = cam.CFrame:Lerp(want, 1 - math.exp(-dt * 5))
	cam.Focus = CFrame.new(at)
	if lift.t >= 1 or (lift.t > 0.15 and input:take("light")) then
		lift = nil
		runs:reset()
		ride:place(top)
	end
end

local look = nil
if RunService:IsStudio() then
	-- Look: "x y z tx ty tz" holds the camera still, for pictures.
	me:GetAttributeChangedSignal("Look"):Connect(function()
		local n = {}
		for v in string.gmatch(me:GetAttribute("Look") or "", "%S+") do table.insert(n, tonumber(v)) end
		look = if #n == 6 then CFrame.lookAt(Units.at(n[1], n[2], n[3]), Units.at(n[4], n[5], n[6])) else nil
		hud.gui.Enabled = look == nil
	end)
end
local BEHIND, sendT, first = 0.14, 0, true
RunService:BindToRenderStep("CrownIsland", Enum.RenderPriority.Camera.Value + 1, function(dt)
	debug.profilebegin("Island ride")
	local s, now = ride.s, workspace:GetServerTimeNow()
	local pose = if lift then ride.draw else ride:advance(dt)
	if not lift then
		s = ride.s
		chain:update(dt, s.mode)
		runs:update(s)
	end
	local run = runs.run
	local mine = rigs[me] and rigs[me].rig
	hud:update(chain.left, Chain.hold, s.z, run and runs:clock(s))
	if mine then mine:pose(pose, dt, s.apexIn); mine:shade(pose, course) end
	if lift then rideLift(dt) else ride:camera(cam, dt, onTouch) end
	heist:update(s, pose, dt, now % 10000, mine, cam, onTouch, lift ~= nil)
	if heist.view then cam.CFrame = cam.CFrame:Lerp(heist.view.cf, heist.view.k); cam.FieldOfView += (52 - cam.FieldOfView) * heist.view.k end
	input:settle()
	effects:update(s, dt, chain.n, mine and mine.rear, onTouch)
	audio:update(s, dt, mine and mine.crank)
	if look then cam.CFrame, cam.Focus, cam.FieldOfView = look, look * CFrame.new(0, 0, -20), 60 end
	debug.profileend()
	sendT += dt
	if sendT >= Pose.interval then sendT = 0; stream:FireServer(Pose.pack(pose)) end
	local eye = cam.CFrame.Position
	local when = now - BEHIND
	for player, r in rigs do
		if player == me or #r.samples == 0 then continue end
		while #r.samples > 2 and r.samples[2].t <= when do table.remove(r.samples, 1) end
		local a, b = r.samples[1], r.samples[2] or r.samples[1]
		local k = if b.t > a.t then math.clamp((when - a.t) / (b.t - a.t), 0, 1) else 0
		if (a.s.x - b.s.x) ^ 2 + (a.s.z - b.s.z) ^ 2 > 81 then k = if k >= 1 then 1 else 0 end
		r.rig:pose(Pose.blend(a.s, b.s, k, r.draw), dt)
		r.rig:shade(r.draw, course)
	end
	debug.profilebegin("Island scenery")
	world:stream(eye)
	if not lift then world:clear(cam, pose, dt, s.mode == "grind") end
	world:animate(now % 10000, eye)
	for _, m in world.mats do
		if not m.item then for _, item in items do if math.abs(item.x - m.x) < 0.1 and math.abs(item.z - m.z) < 0.1 then m.item = item end end end
		if not m.item then continue end
		local age = if m.item.hit >= 0 then ride.s.runTime - m.item.hit else 9
		local dip = if age >= 0 and age < 0.8 then math.exp(-age * 5) * math.cos(age * 20) else 0
		if dip ~= 0 or m.moved then m.part.CFrame = m.cf - Vector3.new(0, dip * 0.9 * S, 0); m.moved = dip ~= 0 end
	end
	debug.profileend()
	if first and s.speed > 3 then first = false; task.delay(9, function() hud.keys.Visible = false end) end
end)
hud:ready()
