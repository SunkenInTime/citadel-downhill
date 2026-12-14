-- Flat Roblox bind bones, driven with the same pivots and target points as
-- RiderView. Each entry of 'rig' maps a point on the unposed bike to this pose.
local Units = require(script.Parent.Units)
local E = game:GetService("ReplicatedStorage").Engine
local config = require(E.config.tuning)
local Mesh = require(script.Parent.Mesh)
local Cape = require(script.Parent.Cape)
local Rider = {}
Rider.__index = Rider

local bind, locks = {}, {}
for name, node in Mesh.nodes do
	bind[name] = Vector3.new(unpack(node.offset))
	if node.phase then
		locks[name] = node.phase
	end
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
local function solve(rig, a, b, endPoint, start, target, pole, parent)
	local u = bind[b] - bind[a]
	local v = endPoint - bind[b]
	local m, n = u.Magnitude, v.Magnitude
	local dir = target - start
	local d = math.clamp(dir.Magnitude, math.abs(m - n) + 0.001, m + n - 0.001)
	dir = if dir.Magnitude < 0.0001 then -Vector3.yAxis else dir.Unit
	local along = (m * m - n * n + d * d) / (2 * d)
	local normal = pole - dir * dir:Dot(pole)
	if normal.Magnitude < 0.0001 then
		normal = Vector3.xAxis
	end
	local elbow = start + dir * along + normal.Unit * math.sqrt(math.max(0, m * m - along * along))
	local finish = start + dir * d
	local upper = CFrame.fromRotationBetweenVectors(parent * u, elbow - start) * parent
	rig[a] = shift(bind[a], start, upper)
	rig[b] = shift(bind[b], elbow, CFrame.fromRotationBetweenVectors(upper * v, finish - elbow) * upper)
	return finish
end

-- The spokes read as a soft disc at speed. Keep the radius and opacity
-- curve tied to the bike, including when the fork spins under the rider.
local metal = require(E.config.look).RIDER.metalLit
local spokeColor = Color3.fromRGB(bit32.rshift(metal, 16), bit32.extract(metal, 8, 8), bit32.band(metal, 255))
local function speedDisc(model)
	local part = Mesh.decorate(Instance.new("Part"))
	part.Name = "Spokes"
	part.Shape = Enum.PartType.Cylinder
	part.Size = Vector3.new(0.001, 0.6 * Units.studs, 0.6 * Units.studs)
	part.Color = spokeColor
	part.Transparency = 1
	part.Parent = model
	return part
end

-- Bind the material groups while the rest of the course is being built.
-- Studio can take many frames to upload all the skins. Keep their bounds
-- at the start of the shot, which can be kilometres from the world origin.
function Rider.fit(parent, spawnPoint)
	local model = Instance.new("Model")
	model.Name = "Rider"
	-- All skinned material groups share a render cluster, isolated from
	-- streamed scenery. Keep the moving silk and translucent spoke discs
	-- beside that rig. Putting a live mesh inside its Humanoid rebuilds
	-- the cluster on every vertex update, even with an unchanged pose.
	local bound = Instance.new("Model")
	bound.Name = "Rig"
	Mesh.isolate(bound)
	local parts = Mesh.place("rider", bound, CFrame.identity)
	bound.Parent = model
	local mounts = table.create(#parts)
	local offset = if spawnPoint then spawnPoint * Units.studs else Vector3.zero
	for i, part in parts do
		mounts[i] = part.CFrame
		if spawnPoint then
			part.CFrame += offset
		end
	end
	model.Parent = parent
	return { model = model, parts = parts, mounts = mounts }
end

function Rider.new(parent, remote, ghost, kit)
	kit = kit or Rider.fit(nil)
	local model, parts, mounts = kit.model, kit.parts, kit.mounts
	if ghost then
		model.Name = "Best run"
	end
	local joints, rig = {}, {}
	for name in bind do
		joints[name] = {}
		rig[name] = CFrame.identity
	end
	for i, part in parts do
		if ghost then
			part.CastShadow = false
			part.Transparency = 0.55
			part.Color = Color3.fromRGB(127, 200, 255)
		end
		for _, joint in part:GetChildren() do
			if joint:IsA("Bone") then
				table.insert(joints[joint.Name], { bone = joint, center = mounts[i].Position })
			end
		end
	end
	local cape = Cape.new(model, remote or ghost)
	if ghost then
		cape.part.Transparency = 0.46
	end
	model.Parent = parent
	return setmetatable({
		model = model,
		discs = { FrontWheel = speedDisc(model), RearWheel = speedDisc(model) },
		opacity = if ghost then 0.45 else 1,
		alpha = 0,
		parts = parts,
		mounts = mounts,
		frames = table.create(#parts),
		cape = cape,
		joints = joints,
		rig = rig,
		crank = level,
		off = 0,
		joint = 0,
		smooth = {},
		springs = {},
	}, Rider)
end

-- The white suit picks up the blue sky as it enters the wall's shade.
-- Keep the vermilion and gold fabric warm through the same transition.
local plain = Color3.new(1, 1, 1)
-- The real sun also falls away in shade. A light cool tint here lets
-- the folds keep their blue without tinting skin and hair twice.
local shaded = Color3.fromRGB(226, 232, 251)
function Rider:shade(covered, dt, snap)
	local target = if covered then 1 else 0
	local old = self.lane or 0
	if old == target then
		return
	end
	local lane = if snap then target else old + (target - old) * math.min(1, dt * 8)
	if math.abs(lane - target) < 1 / 255 then
		lane = target
	end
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

-- Numerical rig settings come from the same RiderView as the originals
-- used to animate the web game. The visual springs run separately from
-- the deterministic bike, including for ghosts and network opponents.
local motion = game:GetService("HttpService"):JSONDecode(buffer.tostring(require(script.Parent.Data).read("Posture")))
local body, rates, rail = motion.BODY, motion.MOTION, motion.RAIL
local spineAxis = Vector3.new(0, 0.26, -0.245).Unit
local axleBase = bind.RearWheel.Z - bind.FrontWheel.Z
local armLength = (bind.ForearmL - bind.UpperArmL).Magnitude
	+ Vector3.new(0.00439379, -0.08236206, -0.2655265).Magnitude
local function mix(x, y, k) return x + (y - x) * k end
local function sat(x) return x / (1 + x ^ 4) ^ 0.25 end
local function sided(x, hi, lo)
	local soft = (math.sqrt(x * x + 0.1225) - 0.35) / (math.sqrt(1.1225) - 0.35)
	return 0.5 * (hi + lo) * soft + 0.5 * (hi - lo) * x
end
local function unweight(speed)
	local v = speed * speed
	return v / (v + rates.lightRate * rates.lightRate)
end

-- Follow a moving target using 4 ms (or shorter) integration steps.
-- Snap the spring and its velocity together on teleports and restarts.
local function spring(self, key, target, rate, dt, frequency)
	local sp = self.springs[key]
	if dt <= 0 or not sp then
		self.springs[key] = { x = target, v = 0, t = target }
		return target, 0
	end
	local omega = frequency or rate[1]
	local zeta = if frequency then rates.hipZeta else rate[2]
	local n = math.max(1, math.ceil(dt / 0.004))
	local h = dt / n
	local x, v = sp.x, sp.v
	for i = 1, n do
		local goal = mix(sp.t, target, i / n)
		v += ((goal - x) * omega * omega - 2 * zeta * omega * v) * h
		x += v * h
	end
	sp.x, sp.v, sp.t = x, v, target
	return x, v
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
			target = self.crank + (if math.abs(a) <= math.abs(b) then a else b)
			target += wrap((if lean > 0 then 0 else math.pi) - target) * smooth(
				body.pedalLean[1],
				body.pedalLean[2],
				math.abs(lean)
			) * body.pedalDrop
		end
		self.crank += wrap(target - self.crank) * (1 - math.exp(-8 * dt))
		self.off = wrap(self.crank - s.pedalPhase)
	end
	return self.crank
end

local function rootTransform(self, s, dt, carve, bank, wall, manual, grind, float, railSlide, kick, scrub)
	local yaw = s.heading - s.driftAngle - s.railYaw + s.wallYaw
	local pf = mix(config.DRIFT.pivotFwd, -bind.FrontWheel.Z, grind)
	local dip = grind * math.asin(math.min(1, rail.rearDrop * s.railScrape / axleBase))
	self.joint = (self.joint + s.speed * dt / config.GRIND.jointPitch) % 1
	local knock = grind
		* (1 + rail.knockSlide * railSlide)
		* math.exp(-self.joint * 5)
		* math.sin(math.min(1, self.joint * 6) * math.pi)
	local lift = bind.RearWheel.Z * math.sin(grind * manual * config.TRICK.manualPitch * 0.85)
	local pos = Vector3.new(
		s.x + s.wallFace + pf * (math.sin(yaw) - math.sin(s.heading)),
		s.y + knock * rail.knock + lift + bind.FrontWheel.Z * math.sin(dip),
		s.z + pf * (math.cos(yaw) - math.cos(s.heading))
	)
	local bankAngle = -carve + bank * config.WALL.bank * (1 - 0.14 * float)
	local pitch = s.pitch * (0.85 + 0.15 * wall) + dip + (if self.joint < 0.5 then knock else -knock) * rail.knockPitch
	local frame = CFrame.new(pos) * CFrame.fromOrientation(pitch, yaw, bankAngle)
	local bail = s.bailTime or 0
	local turn = if bail > 0
		then CFrame.fromOrientation(bail * 7, bail * 2, bail * 5)
		else CFrame.fromOrientation(
			s.trickPitch + kick * 0.1,
			s.trickYaw - s.whip * config.PHYS.whipYaw * (1 - scrub) + s.revertYaw + kick * 0.55,
			-s.trickRoll - s.whip * config.PHYS.whipRoll * (1 + scrub)
		)
	return frame * pivot(Vector3.new(0, 0.75, 0), turn), knock
end

local function poseBike(rig, s, bars, crank, drop)
	local spin = CFrame.Angles(-s.wheelSpin, 0, 0)
	local fork = bars + s.trickFork + (s.driftAngle + s.railYaw) * config.DRIFT.forkFollow - s.whip * 0.3
	local tail = pivot(Vector3.new(0, 0.6, -0.35), CFrame.fromAxisAngle(steerAxis, s.trickFrame))
	rig.FrameGroup = tail * CFrame.new(0, -drop, 0)
	rig.ForkGroup = rig.FrameGroup * pivot(bind.ForkGroup, CFrame.fromAxisAngle(steerAxis, fork - s.trickFrame))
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

local function poseLimbs(rig, s, slide, air, wall, stand, go, sprint, sq, brake, chute, grind, kneeBy, armBy)
	local direction = if s.driftAngle + s.railYaw < 0 then -1 else 1
	local elbowBase = 0.3
		+ 0.55 * s.tuck
		+ 0.5 * wall
		+ 0.3 * slide
		+ 0.3 * sprint
		+ 0.25 * math.max(0, sq)
		+ 0.22 * stand * go * (1 - brake)
		- 0.12 * stand * (1 - go)
		+ 0.2 * grind
	local kneeOut = 0.12
		+ 0.16 * s.tuck
		+ 0.2 * wall
		+ 0.1 * stand * go
		+ 0.12 * s.trickCurl
		+ 0.08 * math.max(brake, chute)
		+ 0.1 * grind
	for _, side in sides do
		local sg = side.sg
		local spindle = rig.CrankGroup * bind[side.pedal]
		local ankle = spindle + Vector3.new(0, 0.081, 0.08)
		local driftFoot = if sg == direction then smooth(0.35, 0.8, slide) * (1 - air) else 0
		local off = math.max(driftFoot, s.trickFeet)
		if off > 0.001 then
			local up = 0.1 + rail.footUp * grind + 0.4 * math.tan(math.min(0.9, math.abs(s.lean)))
			local target = if driftFoot >= s.trickFeet
				then Vector3.new(sg * 0.42, up, -0.3)
				else Vector3.new(sg * 0.17, 0.62, 0.12)
			ankle = ankle:Lerp(target, off)
		end
		local open = sided(sg * kneeBy, 0.34, -0.07)
		ankle = solve(
			rig,
			side.hip,
			side.knee,
			bind[side.foot],
			rig.Pelvis * bind[side.hip],
			ankle,
			Vector3.new(sg * (kneeOut + 0.5 * driftFoot + open), 0.1, -1),
			rig.Pelvis.Rotation
		)
		rig[side.foot] = shift(bind[side.foot], ankle, CFrame.Angles(-0.45 * off, 0, 0))
		-- The boot can leave the spindle. Its pedal stays on the bike.
		rig[side.pedal] = shift(bind[side.pedal], spindle, rig.FrameGroup.Rotation)
		local grip = rig.ForkGroup * side.grip
		grip = grip:Lerp(rig.Torso * (bind.Torso + Vector3.new(sg * 0.3, 0.02, -0.42)), s.trickHands)
		grip = grip:Lerp(rig.Torso * (bind.Torso + Vector3.new(sg * 0.75, 0.25, 0.15)), s.arms)
		local e = math.clamp(elbowBase + sided(sg * armBy, -0.1, 0.3), 0.1, 1.2)
		solve(
			rig,
			side.shoulder,
			side.elbow,
			side.grip,
			rig.Torso * bind[side.shoulder],
			grip,
			Vector3.new(sg * (0.5 + 0.7 * e), -0.45 + 0.5 * e, 0.5 - 0.15 * e),
			rig.Torso.Rotation
		)
	end
end

-- Dust comes off the contact patch even when the bike is banked against
-- a wall. The original emitters handle the scrape, snap and re-grip bursts.
function Rider:stone(system, s, dt)
	local rear, front = Vector3.zero, Vector3.zero
	if s.grind > 0.5 or s.wallOn > 0.5 then
		local root = self.root
		local down = root.UpVector * 0.345
		rear = root * (self.rig.RearWheel * bind.RearWheel) - down
		front = root * (self.rig.FrontWheel * bind.FrontWheel) - down
	end
	system:stone(s, dt, rail, rear, front)
end

function Rider:update(s, elapsed, reset)
	local here = Vector3.new(s.x, s.y, s.z)
	reset = reset or not self.last or (here - self.last).Magnitude > rates.teleport
	self.last = here
	local dt = if reset then 0 else math.min(elapsed, 0.1)
	if reset then
		self.bob, self.bobV, self.off, self.joint, self.crank = 0, 0, 0, 0, level
	end
	self.time = self.cape.clock or ((self.time or 0) + dt)
	local bank = math.max(0, s.wallRoll)
	local wall = math.min(1, bank)
	local manual = approach(self, "manual", s.manual, 9, dt)
	local airK = approach(self, "air", s.air, 10, dt)
	local pedal = approach(self, "pedal", if s.pedal > 0.5 then 1 else 0, 9, dt)
	local grind = approach(self, "grind", s.grind, 12, dt)
	local drift =
		approach(self, "drift", if s.drift > 0.5 then math.min(1, math.abs(s.driftAngle) / 0.32) else 0, 10, dt)
	local grip = approach(self, "grip", if s.wallOn > 0.5 then s.wallGrip else 1, 14, dt)
	local fast = smooth(body.sepSpeed[1], body.sepSpeed[2], s.speed)
	local lean = s.lean * (1 - wall)
	local look = spring(self, "look", lean * 0.3 + s.steer * (0.22 * (1 - fast) + 0.06), rates.look, dt)
	local shoulder = spring(self, "shoulder", lean, rates.shoulder, dt)
	local roll, rollV = spring(self, "roll", s.lean, rates.roll, dt)
	local carve = roll * (1 - wall)
	local hipW = mix(rates.hip[1], rates.hip[2], fast) * (if s.air > 0.5 then rates.hipAir else 1)
	local hip, hipV = spring(self, "hip", roll, rates.hip, dt, hipW)
	hip *= 1 - wall
	local bars = spring(self, "bars", s.steerAngle, rates.bars, dt)
	local light, settle = unweight(rollV) * (1 - wall), unweight(hipV) * (1 - wall)
	local float = wall * (1 - grip)
	local kick = if s.wallKick > 0 then math.sin(math.pi * math.min(1, (1 - s.wallKick) * 1.1)) else 0
	local railSlide = grind * math.min(1, math.abs(s.railYaw) / rail.slideFull)
	local scrub = s.scrub * (1 - config.TRICK.scrubYaw)
	local root, knock = rootTransform(self, s, dt, carve, bank, wall, manual, grind, float, railSlide, kick, scrub)
	local rig = self.rig
	local sq = math.clamp(s.squash, -0.5, 1.25)
	local drop = sq * motion.TRAVEL
	local crank = crankAngle(self, s, hip * (1 - airK) * (1 - grind), dt)
	poseBike(rig, s, bars, crank, drop)
	local stand = (1 - pedal) * (1 - manual)
	local sprint = pedal * (1 - smooth(7, 14, s.speed))
	local rock = math.sin(crank) * sprint
	local tuck, curl = s.tuck, s.trickCurl
	local stay = 1 - airK
	local air = airK * (1 - wall)
	local slide = math.max(drift, railSlide)
	local inside = if s.driftAngle + s.railYaw < 0 then -1 else 1
	local brake = approach(self, "brake", s.brake * smooth(1.5, 7, s.speed) * (1 - s.air), 8, dt) * (1 - slide)
	local chute = approach(self, "chute", smooth(0.17, 0.5, -s.pitch) * (1 - s.air) * (1 - wall), 6, dt) * (1 - manual)
	local go = math.max(smooth(3.5, 15, s.speed), tuck, chute, air, wall, slide, curl, grind)
	local groundK = stay * (1 - wall) * (1 - drift) * (1 - grind)
	local twist = spring(
		self,
		"twist",
		(s.steerAngle * body.barTwist - s.steer * body.steerTwist * (1 - fast)) * groundK,
		rates.twist,
		dt
	)

	-- The suspension moves the frame, while a slower response at the
	-- pelvis keeps the rider's weight settled over the contact patches.
	local h = math.min(dt, 0.05)
	self.bobV += (((s.bobTarget or 0) - self.bob) * 90 - self.bobV * 14) * h
	self.bob += self.bobV * h
	local square = grind * (1 - railSlide)
	local buzz = smooth(26, 46, s.speed) * (1 - 0.5 * tuck) * stay
	local out = mix(mix(mix(body.hipOut[1], body.hipOut[2], fast), rail.hipOut, grind), 0.05, math.max(slide, airK))
	local px = 0.035 * rock + 0.08 * wall - 0.03 * inside * slide - math.sin(hip) * out
	local py = self.bob
		- knock * rail.knock
		- 0.005 * stand * go
		+ 0.06 * sprint
		- 0.09 * tuck
		- drop
		- 0.045 * math.max(0, sq)
		+ 0.03 * math.min(0, sq)
		- 0.03 * air
		- 0.07 * curl
		- 0.03 * slide
		- 0.03 * manual
		- 0.085 * brake
		- 0.04 * chute
		+ (rates.light * light - rates.settle * settle) * stay
		- rail.crouch[1] * square * (1 - 0.6 * tuck)
		+ 0.09 * wall
		+ 0.05 * float
		+ 0.05 * kick
		+ math.sin(self.time * 61) * 0.004 * buzz
	local pz = 0.07 * stand * go
		+ 0.05 * pedal * smooth(22, 30, s.speed)
		- 0.08 * sprint
		+ 0.1 * tuck
		+ 0.04 * air
		+ 0.03 * curl
		+ 0.05 * slide
		+ 0.2 * manual
		+ 0.25 * brake
		+ 0.19 * chute
		- 0.06 * wall
		+ rail.crouch[2] * square
	local pitch = 0.13 * stand * (1 - go)
		- 0.26 * stand * go
		- 0.1 * pedal * (1 - sprint) * smooth(8, 20, s.speed)
		- 0.15 * pedal * smooth(22, 30, s.speed)
		- 0.18 * sprint
		- 0.3 * tuck
		- 0.08 * math.max(0, sq - tuck * 0.6)
		- 0.06 * air
		- 0.25 * curl
		- 0.06 * slide
		+ 0.2 * manual
		- 0.1 * brake
		+ 0.06 * chute
		- rates.settlePitch * settle * stay
		- rail.crouch[3] * square * (1 - 0.5 * tuck)
		- 0.2 * wall
		+ 0.08 * float
		+ 0.12 * kick
	local separate = mix(mix(body.sep[1], body.sep[2], fast), rail.counter, grind)
	local hipBack = (carve - hip * (1 - separate)) * stay * body.sepHips
	local chestBack = (carve - shoulder * (1 - separate)) * stay
	local hipRoll = 0.07 * rock
		+ mix(hipBack, carve * 0.22, math.max(slide, airK))
		- 0.2 * wall
		+ s.trickRoll * 0.3
		+ s.whip * config.PHYS.whipRoll * 0.5
	local chest = (chestBack - hipBack) * body.spineGain * (1 - slide) - 0.12 * wall
	local yaw = (s.driftAngle + s.railYaw) * 0.3 + s.whip * config.PHYS.whipYaw * (1 - scrub) * 0.55
	local spine = 0.1 * stand * (1 - go)
	local hinge = if pitch < 0 then 0.78 else 0.5
	local hips = CFrame.new(px, py, pz)
	local upper = pivot(
		bind.Torso,
		CFrame.Angles(0, 0, chest)
			* CFrame.Angles(pitch * (1 - hinge) + spine, yaw, 0)
			* CFrame.fromAxisAngle(spineAxis, twist)
	)
	local reachPitch = 0
	local bail = s.bailTime or 0
	for iteration = 1, 5 do
		rig.Pelvis = hips
			* pivot(bind.Pelvis, CFrame.Angles(0, 0, hipRoll) * CFrame.Angles(pitch * hinge + reachPitch, 0, 0))
		rig.Torso = rig.Pelvis * upper
		if s.trickHands >= 0.5 or s.arms >= 0.5 or bail > 0 or iteration == 5 then
			break
		end
		local reach = 0
		for _, side in sides do
			reach = math.max(reach, (rig.Torso * bind[side.shoulder] - rig.ForkGroup * side.grip).Magnitude)
		end
		local over = reach - armLength * body.reach
		if over <= 0.001 then
			break
		end
		reachPitch -= math.min(0.3, over * 2.6)
	end
	rig.RiderRoot = rig.Pelvis

	-- Look through the bend while the body rolls under the head. Fade
	-- that correction away during a rotation or a tumble.
	local head = rig.Torso.Rotation * CFrame.Angles(0.06 - (pitch + spine + reachPitch) * 0.85, 0, 0)
	local aim = root.Rotation:Inverse()
		* CFrame.fromOrientation(0.05 * wall + s.pitch * 0.5, s.heading - look + math.sin(self.time * 0.4) * 0.04, 0)
	local _, angle = head:ToObjectSpace(aim):ToAxisAngle()
	if angle > 0.0001 then
		local rot = math.max(math.abs(s.trickPitch), math.abs(s.trickYaw), math.abs(s.trickRoll) * 0.7)
		local corner = math.max(math.abs(lean), math.abs(carve), math.abs(hip))
		local grounded = stay * (1 - wall) * (1 - slide) * (1 - grind)
		local want = (0.5 + 0.3 * math.max(wall, slide, grind, grounded * smooth(0.05, 0.3, corner)))
			* (1 - smooth(0.35, 1.1, rot))
			* (1 - math.min(1, bail * 4))
		head = head:Lerp(aim, want * math.min(1, motion.NECK / angle))
	end
	rig.Head = shift(bind.Head, rig.Torso * bind.Head, head)
	-- A deep tuck can take the pelvis below the top of the saddle.
	-- Slide the seat and both rails together along the sloping post.
	-- Keep the crank, pedals and suspension on the frame.
	local pelvis = rig.FrameGroup:PointToObjectSpace(rig.Pelvis * bind.Pelvis)
	local sink = math.clamp(bind.Saddle.Y + 0.086 - pelvis.Y, 0, 0.132)
	rig.Saddle = rig.FrameGroup * CFrame.new(0, -sink, -sink * 0.28)

	-- Roots follow the head. The authored squared tip weights pick up
	-- RiderMaterial's two frequencies and the lift of the slipstream.
	local sp = math.clamp(s.speed / 26, 0, 1)
	local amp = 0.0025 + 0.016 * sp
	local t = self.time
	for name, phase in locks do
		local wave = 0.7 * math.sin(t * 7.3 + phase * 0.12 - 4) + 0.3 * math.sin(t * 19 + phase)
		local lift = 0.5 * math.sin(t * 11.3 + phase * 0.7) + sp * 0.35
		rig[name] = rig.Head * CFrame.new(amp * wave, amp * lift, amp * sp * 1.2)
	end
	poseLimbs(
		rig,
		s,
		slide,
		airK,
		wall,
		stand,
		go,
		sprint,
		sq,
		brake,
		chute,
		grind,
		sat(hip / 0.55) * groundK,
		sat(shoulder / 0.55) * groundK
	)

	-- When another rider appears the renderer can use the bind bounds
	-- for a frame. Keep the material groups at the bike, including at rest.
	-- Only the pose and rotation belong in the bone transforms.
	local offset = here * Units.studs
	for i, mount in self.mounts do
		self.frames[i] = mount + offset
	end
	if self.model.Parent then
		workspace:BulkMoveTo(self.parts, self.frames, Enum.BulkMoveMode.FireCFrameChanged)
	else
		-- Rivals get their first pose before their model enters Workspace.
		for i, part in self.parts do
			part.CFrame = self.frames[i]
		end
	end
	local tilt = root - here
	for name, deformation in rig do
		local pose = Units.frame(tilt * deformation)
		for _, joint in self.joints[name] do
			-- Every skin stores positions relative to its own centre.
			-- T(-centre) * pose * T(centre), in render units.
			local c = joint.center
			joint.bone.Transform = pose + (pose:VectorToWorldSpace(c) - c)
		end
	end
	local alpha = math.clamp((s.speed - 10) * 0.02, 0, 0.2) * self.opacity
	if alpha > 0 or self.alpha > 0 then
		for name, disc in self.discs do
			if alpha > 0 then
				disc.CFrame = Units.frame(root * rig[name] * CFrame.new(bind[name]))
			end
			if self.alpha ~= alpha then
				disc.Transparency = 1 - alpha
			end
		end
		self.alpha = alpha
	end
	self.cape:update(s, root, rig, elapsed, reset)
	self.root = root
end

return Rider
