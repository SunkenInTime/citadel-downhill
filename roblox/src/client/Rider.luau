-- Flat Roblox bind bones, driven with the same pivots and target points as
-- RiderView. Each entry of 'rig' maps a point on the unposed bike to this pose.
local Units = require(script.Parent.Units)
local E = game:GetService("ReplicatedStorage").Engine
local config = require(E.config.tuning)
local Mesh = require(script.Parent.Mesh)
local Cape = require(script.Parent.Cape)
local Rider = {}
Rider.__index = Rider

local bind = {}
for name, node in Mesh.nodes do
	bind[name] = Vector3.new(unpack(node.offset))
end
local steerAxis = Vector3.new(0, 0.95105654, 0.309017)
local level = -math.atan2(0.164, 0.044)
local TAU = math.pi * 2
local function wrap(n) return (n + math.pi) % TAU - math.pi end
local function smooth(a, b, x)
	local t = math.clamp((x - a) / (b - a), 0, 1)
	return t * t * (3 - 2 * t)
end
local function pivot(p, rotation) return CFrame.new(p) * rotation * CFrame.new(-p) end
local function shift(a, b, rot) return CFrame.new(b) * rot * CFrame.new(-a) end

-- A two-link limb reaches a spindle or a grip. Preserve the actual lengths
-- from the Blender skeleton even if a trick target lies outside its reach.
local function solve(rig, a, b, endPoint, start, target, pole)
	local u = bind[b] - bind[a]
	local v = endPoint - bind[b]
	local m, n = u.Magnitude, v.Magnitude
	local dir = target - start
	local d = math.clamp(dir.Magnitude, math.abs(m - n) + 0.001, m + n - 0.0001)
	dir = if dir.Magnitude < 0.0001 then -Vector3.yAxis else dir.Unit
	local along = (m * m - n * n + d * d) / (2 * d)
	local normal = pole - dir * dir:Dot(pole)
	if normal.Magnitude < 0.0001 then normal = Vector3.xAxis end
	local elbow = start + dir * along + normal.Unit * math.sqrt(math.max(0, m * m - along * along))
	local finish = start + dir * d
	rig[a] = shift(bind[a], start, CFrame.fromRotationBetweenVectors(u, elbow - start))
	rig[b] = shift(bind[b], elbow, CFrame.fromRotationBetweenVectors(v, finish - elbow))
	return finish
end

function Rider.new(parent, remote, ghost)
	local model = Instance.new("Model")
	model.Name = if ghost then "Best run" else "Rider"
	local parts = Mesh.place("rider", model, CFrame.identity)
	local joints, rig = {}, {}
	for name, offset in bind do
		joints[name] = {}
		rig[name] = CFrame.identity
		for _, part in parts do
			if ghost then
				part.Transparency = 0.55
				part.Color = Color3.fromRGB(127, 200, 255)
			end
			table.insert(joints[name], part[name])
		end
	end
	local cape = Cape.new(model, remote or ghost)
	if ghost then cape.part.Transparency = 0.46 end
	model.Parent = parent
	return setmetatable({
		model = model,
		parts = parts,
		cape = cape,
		joints = joints,
		rig = rig,
		crank = level,
		off = 0,
		joint = 0,
		smooth = {},
	}, Rider)
end

-- The white suit picks up the blue sky as it enters the wall's shade.
-- Keep the vermilion and gold fabric warm through the same transition.
local plain = Color3.new(1, 1, 1)
local shaded = Color3.fromRGB(149, 169, 241)
function Rider:shade(covered, dt, snap)
	local target = if covered then 1 else 0
	local old = self.lane or 0
	if old == target then return end
	local lane = if snap then target else old + (target - old) * math.min(1, dt * 8)
	if math.abs(lane - target) < 1 / 255 then lane = target end
	self.lane = lane
	local tint = plain:Lerp(shaded, lane)
	for _, part in self.parts do
		part.Color = tint
	end
	self.cape.lane = lane
end

function Rider:destroy()
	self.cape:destroy()
	self.model:Destroy()
end

local function approach(self, key, target, rate, dt)
	local old = self.smooth[key]
	local v = if not old or dt == 0 then target else target + (old - target) * math.exp(-rate * dt)
	self.smooth[key] = v
	return v
end

local function crankAngle(self, s, lean, dt)
	if s.pedal > 0.5 then
		self.off *= math.exp(-7 * dt)
		self.crank = s.pedalPhase + self.off
	else
		local target
		if s.drift > 0.5 and math.abs(s.driftAngle) > 0.12 then
			target = if s.driftAngle > 0 then 0 else math.pi
		else
			local a, b = wrap(level - self.crank), wrap(level + math.pi - self.crank)
			target = self.crank + (if math.abs(a) < math.abs(b) then a else b)
			target += wrap((if lean > 0 then 0 else math.pi) - target) * smooth(0.14, 0.57, math.abs(lean)) * 0.8
		end
		self.crank += wrap(target - self.crank) * (1 - math.exp(-8 * dt))
		self.off = wrap(self.crank - s.pedalPhase)
	end
	return self.crank
end

local function rootTransform(self, s, dt, lean, wall, manual, bank)
	local tuning = config.TRICK
	local kick = if s.wallKick > 0 then math.sin(math.pi * math.min(1, (1 - s.wallKick) * 1.1)) else 0
	local yaw = s.heading - s.driftAngle - s.railYaw + s.wallYaw
	local pf = config.DRIFT.pivotFwd * (1 - s.grind) - s.grind * bind.FrontWheel.Z
	local dip = s.grind * math.asin(0.1 * s.railScrape / 1.04)
	self.joint = (self.joint + s.speed * dt / config.GRIND.jointPitch) % 1
	local knock = s.grind * math.exp(-self.joint * 5) * math.sin(math.min(1, self.joint * 6) * math.pi)
	local lift = bind.RearWheel.Z * math.sin(manual * tuning.manualPitch * 0.85)
	local pos = Vector3.new(
		s.x + s.wallFace + pf * (math.sin(yaw) - math.sin(s.heading)),
		s.y + 0.012 * knock + lift + bind.FrontWheel.Z * math.sin(dip),
		s.z + pf * (math.cos(yaw) - math.cos(s.heading))
	)
	local float = wall * (1 - s.wallGrip) * s.wallOn
	local bankAngle = -lean + bank * config.WALL.bank * (1 - 0.14 * float)
	local frame = CFrame.new(pos) * CFrame.fromOrientation(s.pitch * (0.85 + 0.15 * wall) + dip, yaw, bankAngle)
	local scrub = s.scrub * (1 - tuning.scrubYaw)
	local turn = CFrame.fromOrientation(
		s.trickPitch + kick * 0.1,
		s.trickYaw - s.whip * config.PHYS.whipYaw * (1 - scrub) + s.revertYaw + kick * 0.55,
		-s.trickRoll - s.whip * config.PHYS.whipRoll * (1 + scrub)
	)
	return frame * pivot(Vector3.new(0, 0.75, 0), turn)
end

local function poseBike(rig, s, bars, crank, drop)
	local spin = CFrame.Angles(-s.wheelSpin, 0, 0)
	local fork = bars + s.trickFork + (s.driftAngle + s.railYaw) * config.DRIFT.forkFollow - s.whip * 0.3
	local tail = pivot(Vector3.new(0, 0.6, -0.35), CFrame.fromAxisAngle(steerAxis, s.trickFrame))
	rig.FrameGroup = CFrame.new(0, -drop, 0) * tail
	rig.ForkGroup = CFrame.new(0, -drop, 0) * pivot(bind.ForkGroup, CFrame.fromAxisAngle(steerAxis, fork))
	rig.FrontWheel = rig.ForkGroup * CFrame.new(0, drop * 1.15, 0) * pivot(bind.FrontWheel, spin)
	rig.RearWheel = tail * pivot(bind.RearWheel, spin)
	rig.CrankGroup = rig.FrameGroup * pivot(bind.CrankGroup, CFrame.Angles(-crank, 0, 0))
end

local sides = {
	{
		sg = -1,
		hip = "ThighL",
		knee = "ShinL",
		foot = "BootL",
		pedal = "PedalLeft",
		shoulder = "UpperArmL",
		elbow = "ForearmL",
	},
	{
		sg = 1,
		hip = "ThighR",
		knee = "ShinR",
		foot = "BootR",
		pedal = "PedalRight",
		shoulder = "UpperArmR",
		elbow = "ForearmR",
	},
}
for _, side in sides do
	side.grip = bind.ForkGroup + Vector3.new(side.sg * 0.277, 0.153, -0.078)
end

local function poseLimbs(rig, s, lean, slide, air, wall, tuck, stand, sprint, sq)
	local direction = if s.driftAngle + s.railYaw < 0 then -1 else 1
	local elbow = 0.3
		+ 0.55 * tuck
		+ 0.5 * wall
		+ 0.3 * slide
		+ 0.3 * sprint
		+ 0.25 * math.max(0, sq)
		+ 0.22 * stand
		+ 0.2 * s.grind
	for _, side in sides do
		local sg = side.sg
		local open = sg * math.clamp(lean / 0.55, -1, 1) * (1 - air) * (1 - wall)
		local spindle = rig.CrankGroup * bind[side.pedal]
		local ankle = spindle + (bind[side.foot] - bind[side.pedal])
		local driftFoot = if sg == direction then slide else 0
		local off = math.max(driftFoot, s.trickFeet)
		ankle = ankle:Lerp(Vector3.new(sg * 0.49, 0.27, -0.45), driftFoot)
		ankle = ankle:Lerp(Vector3.new(sg * 0.43, 0.57, 0.45), s.trickFeet)
		ankle = solve(
			rig,
			side.hip,
			side.knee,
			bind[side.foot],
			rig.Pelvis * bind[side.hip],
			ankle,
			Vector3.new(sg * (0.13 + 0.34 * math.max(open, -0.2) + 0.15 * slide), 0, -1)
		)
		local boot = CFrame.Angles(-0.45 * off, 0, 0)
		rig[side.foot] = shift(bind[side.foot], ankle, boot)
		rig[side.pedal] = if off > 0.01 then rig[side.foot] else CFrame.new(spindle - bind[side.pedal])
		local grip = rig.ForkGroup * side.grip
		grip = grip:Lerp(rig.Torso * (bind.Torso + Vector3.new(sg * 0.3, 0.02, -0.42)), s.trickHands)
		grip = grip:Lerp(rig.Torso * (bind.Torso + Vector3.new(sg * 0.75, 0.25, 0.15)), s.arms)
		local e = math.clamp(elbow - 0.3 * math.min(0.34, open), 0.1, 1.2)
		solve(
			rig,
			side.shoulder,
			side.elbow,
			side.grip,
			rig.Torso * bind[side.shoulder],
			grip,
			Vector3.new(sg * (0.5 + 0.7 * e), -0.45 + 0.5 * e, 0.5 - 0.15 * e)
		)
	end
end

function Rider:update(s, elapsed, reset)
	local here = Vector3.new(s.x, s.y, s.z)
	reset = reset or not self.last or (here - self.last).Magnitude > 8
	self.last = here
	local dt = if reset then 0 else math.min(elapsed, 0.1)
	local bank = math.max(0, s.wallRoll)
	local wall = math.min(1, bank)
	local manual = approach(self, "manual", s.manual, 9, dt)
	local lean = approach(self, "lean", s.lean, 18, dt) * (1 - wall)
	local bars = approach(self, "bars", s.steerAngle, 25, dt)
	local root = rootTransform(self, s, dt, lean, wall, manual, bank)
	local rig = self.rig
	local sq = math.clamp(s.squash, -0.5, 1.25)
	local drop = sq * 0.065
	local air = approach(self, "air", s.air, 10, dt) * (1 - wall)
	local pedal = approach(self, "pedal", s.pedal, 9, dt)
	local crank = crankAngle(self, s, lean * (1 - air) * (1 - s.grind), dt)
	poseBike(rig, s, bars, crank, drop)
	local stand = (1 - pedal) * (1 - manual)
	local sprint = pedal * (1 - smooth(7, 14, s.speed))
	local rock = math.sin(crank) * sprint
	local tuck, curl = s.tuck, s.trickCurl
	local slide = approach(
		self,
		"slide",
		math.min(1, math.max(math.abs(s.driftAngle) / 0.32, math.abs(s.railYaw) / 0.75)),
		10,
		dt
	)
	local brake = approach(self, "brake", s.brake * smooth(1.5, 7, s.speed) * (1 - air), 8, dt) * (1 - slide)
	local chute = approach(self, "chute", smooth(0.17, 0.5, -s.pitch) * (1 - air) * (1 - wall), 6, dt)
		* (1 - manual)
	local go = math.max(smooth(3.5, 15, s.speed), tuck, chute, air, wall, slide, curl, s.grind)
	local px = 0.035 * rock + 0.08 * wall - math.sin(lean) * (0.13 - 0.08 * slide)
	local py = 0.06 * sprint
		- 0.09 * tuck
		- drop
		- 0.045 * math.abs(sq)
		- 0.03 * air
		- 0.07 * curl
		+ 0.02 * manual
		- 0.085 * brake
		- 0.04 * chute
		+ 0.09 * wall
		- 0.08 * s.grind
		- 0.04 * slide
	local pz = 0.07 * stand * go
		+ 0.05 * pedal * smooth(22, 30, s.speed)
		- 0.08 * sprint
		+ 0.1 * tuck
		+ 0.04 * air
		+ 0.03 * curl
		+ 0.2 * manual
		+ 0.25 * brake
		+ 0.19 * chute
		- 0.06 * wall
	local pitch = 0.13 * stand * (1 - go)
		- 0.26 * stand * go
		- 0.1 * pedal * (1 - sprint) * smooth(8, 20, s.speed)
		- 0.15 * pedal * smooth(22, 30, s.speed)
		- 0.18 * sprint
		- 0.3 * tuck
		- 0.08 * math.max(0, sq - tuck * 0.6)
		- 0.06 * air
		- 0.25 * curl
		- 0.18 * manual
		- 0.1 * brake
		+ 0.06 * chute
		- 0.2 * wall
		- 0.1 * s.grind
	local separate = (0.76 - 0.39 * smooth(2, 14, s.speed)) * (1 - s.grind) + 1.22 * s.grind
	local hipRoll = 0.07 * rock
		+ lean * separate * 0.62 * (1 - air)
		- 0.2 * wall
		+ s.trickRoll * 0.3
		+ s.whip * config.PHYS.whipRoll * 0.5
	local chest = lean * separate * 0.6 * (1 - air) * (1 - slide) - 0.12 * wall
	local twist = bars * 0.54 - s.steer * 0.08 + s.whip * config.PHYS.whipYaw * 0.55
	local hips = CFrame.new(px, py, pz)
	for iteration = 1, 4 do
		rig.Pelvis = hips * pivot(bind.Pelvis, CFrame.Angles(0, 0, hipRoll) * CFrame.Angles(pitch * 0.78, 0, 0))
		rig.Torso = rig.Pelvis * pivot(
			bind.Torso,
			CFrame.Angles(0, 0, chest) * CFrame.Angles(pitch * 0.22, twist, 0)
		)
		if s.trickHands > 0.1 or s.arms > 0.1 or iteration == 4 then break end
		local reach = 0
		for _, side in sides do
			reach = math.max(reach, (rig.Torso * bind[side.shoulder] - rig.ForkGroup * side.grip).Magnitude)
		end
		if reach < 0.619 then break end
		pitch -= math.min(0.14, (reach - 0.619) * 1.8)
	end
	rig.RiderRoot = rig.Pelvis
	rig.Head = rig.Torso
		* pivot(bind.Head, CFrame.fromOrientation(-pitch * 0.78, -lean * 0.24 - s.steer * 0.12, lean * 0.18))
	poseLimbs(rig, s, lean, slide, air, wall, tuck, stand * go, sprint, sq)

	-- Apply world motion in bone space so skinning and the dynamic cloth
	-- use the same pose even on a frame that streams new terrain.
	for name, deformation in rig do
		local delta = Units.frame(CFrame.new(-bind[name]) * root * deformation * CFrame.new(bind[name]))
		for _, joint in self.joints[name] do
			joint.Transform = delta
		end
	end
	self.cape:update(s, root, rig, elapsed, reset)
	self.root = root
end

return Rider
