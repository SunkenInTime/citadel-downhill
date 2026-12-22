local Players = game:GetService("Players")
local RunService = game:GetService("RunService")
local UIS = game:GetService("UserInputService")
local RS = game:GetService("ReplicatedStorage")
local Park = RS:WaitForChild("Park")
local Net = Park:WaitForChild("Net")
local Units, Pose = require(Park.Units), require(Park.Pose)
local Input, Rig, Ride, Chain, Hud = require(script.Input), require(script.Rig), require(script.Ride), require(script.Chain), require(script.Hud)
local state = require(RS.Engine.sim.RiderState)
local me = Players.LocalPlayer

local park = require(RS.Engine.world.course.bikePark):buildBikePark()
local hud = Hud.new(me)
local input = Input.new(hud.gui)
local ride = Ride.new(park, input)
local chain = Chain.new(Net:WaitForChild("Chain"))
local stream = Net:WaitForChild("Pose")

chain.onLink = function(n, what) hud:link(n, what) end
chain.onEnd = function(n, landed) hud:finish(n, landed) end
ride.onEvent = function(e, s) chain:event(e, s) end
ride.onLift = function() hud:shout("Going up!") end

-- Trampolines give under the wheels.
local mats = {}
for _, m in workspace:WaitForChild("BikePark"):GetChildren() do
	if m.Name == "Trampoline" then
		local i, parts = m:GetAttribute("Index"), {}
		for _, p in m:GetChildren() do if p.Name == "Mat" or p.Name == "Star" then parts[p] = p.CFrame end end
		mats[i] = { item = park.tramps[i], parts = parts }
	end
end
local itemList = require(RS.Engine.world.course.parkItems):parkItems(park.course)

local keys = { [Enum.PreferredInput.KeyboardAndMouse] = "W pedal   S brake   A D steer\nSpace hop   Shift dive\nLeft click trick   Right click + W/S flip\nR get back on",
	[Enum.PreferredInput.Gamepad] = "RT pedal   LT brake\nA hop   B dive\nX trick   Y + stick flip" }
local function hint() hud.keys.Text = keys[UIS.PreferredInput] or "" end
UIS:GetPropertyChangedSignal("PreferredInput"):Connect(hint)
hint()

local rigs = {}
local function add(player)
	if rigs[player] then return end
	local r = { rig = Rig.new(player), samples = {}, draw = state:emptySnapshot() }
	rigs[player] = r
	local function on(c) task.spawn(function() r.rig:attach(c) end) end
	player.CharacterAdded:Connect(on)
	if player.Character then on(player.Character) end
end
Players.PlayerAdded:Connect(add)
for _, p in Players:GetPlayers() do add(p) end
Players.PlayerRemoving:Connect(function(p)
	if rigs[p] then rigs[p].rig:destroy(); rigs[p] = nil end
end)
stream.OnClientEvent:Connect(function(player, at, packet)
	local r = rigs[player]
	if not r then return end
	table.insert(r.samples, { t = at, s = Pose.unpack(packet) })
	if #r.samples > 20 then table.remove(r.samples, 1) end
end)

-- In Studio only: set Goto to "x y z heading speed" on yourself to start from anywhere in the park.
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
end

local BEHIND, sendT, first = 0.14, 0, true
RunService:BindToRenderStep("BikePark", Enum.RenderPriority.Camera.Value + 1, function(dt)
	local pose = ride:advance(dt)
	chain:update(dt, ride.s.mode)
	hud:update(chain.left, Chain.hold)
	if rigs[me] then rigs[me].rig:pose(pose, dt) end
	ride:camera(workspace.CurrentCamera, dt)
	sendT += dt
	if sendT >= Pose.interval then
		sendT = 0
		stream:FireServer(Pose.pack(pose))
	end
	local now = workspace:GetServerTimeNow() - BEHIND
	for player, r in rigs do
		if player == me or #r.samples == 0 then continue end
		while #r.samples > 2 and r.samples[2].t <= now do table.remove(r.samples, 1) end
		local a, b = r.samples[1], r.samples[2] or r.samples[1]
		local k = if b.t > a.t then math.clamp((now - a.t) / (b.t - a.t), 0, 1.4) else 0
		if (a.s.x - b.s.x) ^ 2 + (a.s.z - b.s.z) ^ 2 > 81 then k = if k >= 1 then 1 else 0 end
		r.rig:pose(Pose.blend(a.s, b.s, math.min(k, 1), r.draw), dt)
	end
	for i, m in mats do
		local hit = itemList[i].hit
		local age = if hit >= 0 then ride.s.runTime - hit else 9
		local dip = if age >= 0 and age < 0.8 then math.exp(-age * 5) * math.cos(age * 20) else 0
		if dip ~= 0 or m.moved then
			for p, cf in m.parts do p.CFrame = cf - Vector3.new(0, dip * 0.9 * Units.studs, 0) end
			m.moved = dip ~= 0
		end
	end
	if first and ride.s.speed > 3 then
		first = false
		task.delay(14, function() hud.keys.Visible = false end)
	end
end)
