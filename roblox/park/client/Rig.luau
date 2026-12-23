-- One rider: the modelled bike, posed piece by piece, with the player's own avatar riding it. The bike moves by
-- the web game's numbers (Engine.Posture). The body is posed joint by joint (Body.luau), big enough to read from
-- behind on a blocky avatar: it stands to sprint, folds down with speed, hangs off its turns and soaks up landings.
local Units = require(game:GetService("ReplicatedStorage").Park.Units)
local Meshes, Body = require(script.Parent.Meshes), require(script.Parent.Body)
local Engine = game:GetService("ReplicatedStorage").Engine
local tuning, posture = require(Engine.config.tuning), require(Engine.Posture)
local BODY, MOTION, RAIL, TRAVEL = posture.BODY, posture.MOTION, posture.RAIL, posture.TRAVEL
local PHYS, DRIFT, TRICK, GRIND = tuning.PHYS, tuning.DRIFT, tuning.TRICK, tuning.GRIND
local S = Units.studs
local Rig = {}
Rig.__index = Rig
local WHEEL, PIVOT = 0.36, 0.75
local axis = { front = Vector3.new(0, WHEEL, -0.58), rear = Vector3.new(0, WHEEL, 0.56), crank = Vector3.new(0, 0.36, 0.06),
	head = Vector3.new(0, 0.92, -0.42), seat = Vector3.new(0, 0.88, 0.3), bars = Vector3.new(0, 1.12, -0.36) }

function Rig.new(player)
	local self = setmetatable({ player = player, parts = {}, frames = {}, crank = 0, off = 0, joint = 0, eased = {}, springs = {} }, Rig)
	local model = Instance.new("Model")
	model.Name = player.Name .. "'s bike"
	self.model = model
	local color = Units.bikeColor(player.UserId)
	-- Each piece is modelled round the bike's own origin, or round its own axle.
	local function add(group, id, at, tint)
		local p = Meshes.clone(id, CFrame.identity, 1, tint)
		p.CastShadow = true
		p.Parent = model
		table.insert(self.parts, p)
		table.insert(self.frames, { group = group, cf = CFrame.new(at * S + Meshes.centers[id]) })
	end
	local zero = Vector3.zero
	add("frame", "BikeFrame", zero, color)
	add("frame", "BikeTrim", zero)
	add("fork", "BikeFork", zero)
	add("front", "BikeWheel", axis.front)
	add("rear", "BikeWheel", axis.rear)
	add("crank", "BikeCrank", axis.crank)
	self.holder = Instance.new("Part")
	self.holder.Name, self.holder.Anchored, self.holder.CanCollide, self.holder.CanQuery = "Hold", true, false, false
	self.holder.Transparency, self.holder.Size, self.holder.Parent = 1, Vector3.one * 0.2, model
	-- A trail somebody bought: two points on the back wheel, drawn for everybody.
	local a, b = Instance.new("Attachment"), Instance.new("Attachment")
	a.Position, b.Position = Vector3.new(0, 0.3, 0.56) * S, Vector3.new(0, 0.44, 0.56) * S
	a.Parent, b.Parent = self.holder, self.holder
	local t = Instance.new("Trail")
	t.Attachment0, t.Attachment1, t.Lifetime, t.LightEmission, t.LightInfluence, t.FaceCamera, t.Enabled = a, b, 0.5, 0.25, 0, true, false
	t.Transparency, t.WidthScale = NumberSequence.new(0.25, 1), NumberSequence.new(1, 0.1)
	t.Parent = self.holder
	self.trail = t
	for _, name in { "PedalL", "PedalR" } do add(name, "BikePedal", zero) end
	local tag = Instance.new("BillboardGui")
	tag.Size, tag.StudsOffsetWorldSpace, tag.AlwaysOnTop, tag.MaxDistance = UDim2.fromOffset(200, 64), Vector3.new(0, 7.2, 0), false, 420
	tag.Adornee, tag.Parent = self.holder, model
	local label = Instance.new("TextLabel")
	label.Size, label.BackgroundTransparency, label.RichText, label.TextScaled = UDim2.fromScale(1, 1), 1, true, true
	label.FontFace, label.TextColor3 = Font.fromEnum(Enum.Font.FredokaOne), Color3.new(1, 1, 1)
	local edge = Instance.new("UIStroke")
	edge.Thickness, edge.Parent = 3, label
	label.Parent = tag
	local limit = Instance.new("UITextSizeConstraint")
	limit.MaxTextSize, limit.Parent = 24, label
	local me = player == game:GetService("Players").LocalPlayer
	function self.name()
		local n = self.character and self.character:GetAttribute("Chain") or 0
		local who = if me then "" else player.DisplayName
		label.Text = if n > 1 and not me then `<font color="#FFD23C">x{n}</font>\n{who}` else who
	end
	self.name()
	model.Parent = workspace
	return self
end

--- What they bought at the harbour, worn by the avatar.
local TRAILS = { "yellow", "pink", "teal", "purple", "red", "green" }
function Rig:dress()
	local c = self.character
	if not c then return end
	local paint, trail = c:GetAttribute("Paint") or 0, c:GetAttribute("Trail") or 0
	self.parts[1].Color = Units.bikeColor(self.player.UserId + paint)
	self.trail:SetAttribute("On", trail > 0)
	if trail > 0 then self.trail.Color = ColorSequence.new(Units.tints[TRAILS[(trail - 1) % #TRAILS + 1]]) end
end
function Rig:attach(character)
	self.character = character
	character:GetAttributeChangedSignal("Paint"):Connect(function() self:dress() end)
	character:GetAttributeChangedSignal("Trail"):Connect(function() self:dress() end)
	self:dress()
	character:GetAttributeChangedSignal("Chain"):Connect(self.name)
	self.name()
	-- Any of these waits can outlast the avatar it is for. What arrives late for an old one is not wanted.
	local root, humanoid = character:WaitForChild("HumanoidRootPart", 10), character:WaitForChild("Humanoid", 10)
	if self.character ~= character or not root or not humanoid then return end
	self.root = root
	humanoid.PlatformStand = true
	for _, p in character:GetDescendants() do if p:IsA("BasePart") then p.CanCollide, p.CanQuery, p.CanTouch = false, false, false end end
	for _, name in { "LeftHand", "RightHand", "LeftFoot", "RightFoot", "Head" } do character:WaitForChild(name, 5) end
	if self.character ~= character then return end
	-- Joints arrive in no particular order. Until all of them are here there is nothing to pose.
	local body = Body.new(character)
	while not body and self.character == character and character.Parent do
		task.wait(0.1)
		body = Body.new(character)
	end
	if self.character == character then self.body = body end
end

local function lift(f, k) return CFrame.new(f * S) * k * CFrame.new(-f * S) end

local ID = CFrame.identity
-- The cranks lie flat at 0 and half a turn. The left pedal is at the bottom a quarter turn before 0.
local TAU, LEVEL = math.pi * 2, 0
local SPUN = 21 -- m/s where the legs can no longer keep up, and the rider settles into the attack crouch
local STEER = Vector3.new(0, 0.962, 0.275).Unit -- the modelled fork's own line, through axis.head
local function mix(a, b, k) return a + (b - a) * k end
local function smooth(a, b, x) local t = math.clamp((x - a) / (b - a), 0, 1) return t * t * (3 - 2 * t) end
local function wrap(x) return (x + math.pi) % TAU - math.pi end
function Rig:ease(key, to, rate, dt)
	local was = self.eased[key]
	local v = if not was or dt == 0 then to else to + (was - to) * math.exp(-rate * dt)
	self.eased[key] = v
	return v
end
--- A damped spring after a moving target, in steps of 4 ms or less so it is the same at any frame rate.
function Rig:spring(key, to, omega, zeta, dt)
	local sp = self.springs[key]
	if not sp or dt == 0 then self.springs[key] = { x = to, v = 0, t = to } return to, 0 end
	local n = math.max(1, math.ceil(dt / 0.004))
	local h, x, v = dt / n, sp.x, sp.v
	for i = 1, n do
		v += ((mix(sp.t, to, i / n) - x) * omega * omega - 2 * zeta * omega * v) * h
		x += v * h
	end
	sp.x, sp.v, sp.t = x, v, to
	return x, v
end
--- The cranks follow the pedalling, and coast to level. Through a corner the outside pedal drops.
function Rig:cranks(s, lean, dt)
	if s.pedal > 0.5 and s.speed < SPUN then
		-- Pick the stroke up from wherever the pedals are, always forwards.
		self.off = wrap(self.off) * math.exp(-1.5 * dt)
		self.crank = s.pedalPhase + self.off
		return
	end
	local to
	if s.drift > 0.5 and math.abs(s.driftAngle) > 0.12 then to = if s.driftAngle > 0 then -math.pi / 2 else math.pi / 2
	else
		local a, b = wrap(LEVEL - self.crank), wrap(LEVEL + math.pi - self.crank)
		to = self.crank + (if math.abs(a) <= math.abs(b) then a else b)
		to += wrap((if lean > 0 then -math.pi / 2 else math.pi / 2) - to) * smooth(BODY.pedalLean[1], BODY.pedalLean[2], math.abs(lean)) * BODY.pedalDrop
	end
	self.crank += wrap(to - self.crank) * (1 - math.exp(-8 * dt))
	self.off = wrap(self.crank - s.pedalPhase)
end

--- `s` is the physics' own snapshot, in metres and radians. `lip` is the seconds to a take-off, when known.
function Rig:pose(s, elapsed, lip)
	local here = Vector3.new(s.x, s.y, s.z)
	local reset = not self.last or (here - self.last).Magnitude > MOTION.teleport
	self.last = here
	local dt = if reset then 0 else math.min(elapsed, 0.1)
	if reset then self.off, self.joint, self.crank = 0, 0, LEVEL end
	local manual, air = self:ease("manual", s.manual, 9, dt), self:ease("air", s.air, 10, dt)
	local grind = self:ease("grind", s.grind, 12, dt)
	local drift = self:ease("drift", if s.drift > 0.5 then math.min(1, math.abs(s.driftAngle) / 0.32) else 0, 10, dt)
	local fast = smooth(BODY.sepSpeed[1], BODY.sepSpeed[2], s.speed)
	-- The bike rolls after the physics' lean, the hips after the bike, the shoulders ahead of both.
	local carve = self:spring("roll", s.lean, MOTION.roll[1], MOTION.roll[2], dt)
	local shoulder = self:spring("shoulder", s.lean, MOTION.shoulder[1], MOTION.shoulder[2], dt)
	local hip = self:spring("hip", carve, mix(MOTION.hip[1], MOTION.hip[2], fast) * (if s.air > 0.5 then MOTION.hipAir else 1), MOTION.hipZeta, dt)
	local bars = self:spring("bars", s.steerAngle, MOTION.bars[1], MOTION.bars[2], dt)

	-- ---- the bike
	local railSlide = grind * math.min(1, math.abs(s.railYaw) / RAIL.slideFull)
	local scrub = s.scrub * (1 - TRICK.scrubYaw)
	local yaw = s.heading - s.driftAngle - s.railYaw
	local ahead = mix(DRIFT.pivotFwd, -axis.front.Z, grind)
	local dip = grind * math.asin(math.clamp(RAIL.rearDrop * s.railScrape / (axis.rear.Z - axis.front.Z), -1, 1))
	self.joint = (self.joint + s.speed * dt / GRIND.jointPitch) % 1
	local knock = grind * (1 + RAIL.knockSlide * railSlide) * math.exp(-self.joint * 5) * math.sin(math.min(1, self.joint * 6) * math.pi)
	-- A slide turns the bike about its front tyre, so the back steps out.
	local at = Units.at(s.x + ahead * (math.sin(yaw) - math.sin(s.heading)), s.y + knock * RAIL.knock + axis.front.Z * math.sin(dip) + smooth(0, 0.18, s.bailTime or 0) * 0.42, s.z + ahead * (math.cos(yaw) - math.cos(s.heading)))
	-- Out of the saddle, the bike swings under the rider with every stroke.
	local turning = self:ease("turning", if s.pedal > 0.5 and s.speed < SPUN then 1 else 0, 7, dt)
	local sprint = turning * (1 - smooth(10, SPUN, s.speed))
	local sway = math.cos(self.crank) * sprint * -0.12
	local rest = self:ease("rest", if s.speed < 0.6 and s.pedal < 0.5 and s.air < 0.5 then 1 else 0, 5, dt)
	local bail = s.bailTime or 0
	local turn = if bail > 0 then CFrame.fromOrientation(bail * 7, bail * 2, bail * 5)
		else CFrame.fromOrientation(s.trickPitch, s.trickYaw - s.whip * PHYS.whipYaw * (1 - scrub) + s.revertYaw, -s.trickRoll - s.whip * PHYS.whipRoll * (1 + scrub))
	local base = CFrame.new(at) * CFrame.fromOrientation(s.pitch * 0.85 + dip + (if self.joint < 0.5 then knock else -knock) * RAIL.knockPitch, yaw, -carve - sway + rest * 0.07) * lift(Vector3.new(0, PIVOT, 0), turn)
	self:cranks(s, hip * (1 - air) * (1 - grind), dt)
	-- Suspension: the frame sinks, the wheels stay on the ground.
	local squash = math.clamp(s.squash, -0.5, 1.25)
	local drop = squash * TRAVEL
	local spin = CFrame.Angles(-s.wheelSpin, 0, 0)
	local tail = lift(axis.head, CFrame.fromAxisAngle(STEER, s.trickFrame))
	local groups = { frame = tail * CFrame.new(0, -drop * S, 0), rear = tail * lift(axis.rear, spin) }
	groups.fork = groups.frame * lift(axis.head, CFrame.fromAxisAngle(STEER, bars + s.trickFork + (s.driftAngle + s.railYaw) * DRIFT.forkFollow - s.whip * 0.3 - s.trickFrame))
	groups.front = groups.fork * CFrame.new(0, drop * 1.15 * S, 0) * lift(axis.front, spin)
	groups.crank = groups.frame * lift(axis.crank, CFrame.Angles(-self.crank, 0, 0))
	local feet = {}
	for side, name in { [-1] = "PedalL", [1] = "PedalR" } do
		-- On the end of the modelled arms: left behind and right in front when the crank is at 0.
		local spindle = axis.crank + Vector3.new(side * 0.24, math.sin(self.crank) * -side * 0.17, math.cos(self.crank) * -side * 0.17)
		groups[name] = groups.frame * CFrame.new(spindle * S)
		feet[side] = groups[name].Position / S
	end
	local cfs = table.create(#self.parts)
	for i, f in self.frames do cfs[i] = base * groups[f.group] * f.cf end
	workspace:BulkMoveTo(self.parts, cfs, Enum.BulkMoveMode.FireCFrameChanged)
	self.holder.CFrame = base
	self.rear, self.front = base * (groups.rear * (axis.rear * S)), base * (groups.front * (axis.front * S))
	-- Where an egg rides: over the back wheel, behind the saddle.
	self.rack = base * groups.frame * CFrame.new(Vector3.new(0, 0.75, 0.74) * S)
	self.trail.Enabled = self.trail:GetAttribute("On") == true and s.speed > 6 and bail == 0 and not reset
	self.facing, self.up = yaw, (base * groups.frame).UpVector

	if self.body then self.body:pose(self:ride(s, dt, base, groups, feet, {
		air = air, drift = math.max(drift, railSlide), grind = grind * (1 - railSlide), manual = manual, sprint = sprint, turning = turning, fast = fast,
		carve = carve, shoulder = shoulder, hip = hip, squash = squash, drop = drop, sway = sway, rest = rest, lip = if lip and lip < 0.32 and s.air < 0.5 and s.pitch > 0.06 and s.speed > 8 then 1 else 0, scrub = scrub, bail = bail,
	})) end
end

--- The body for this moment, in the bike's frame. Metres and radians here, studs going out.
function Rig:ride(s, dt, base, groups, feet, w)
	local tuck, curl, stay = s.tuck, math.clamp(s.trickCurl, 0, 1), 1 - w.air
	local inside = if s.driftAngle + s.railYaw < 0 then -1 else 1
	local brake = self:ease("brake", s.brake * smooth(1.5, 7, s.speed) * (1 - s.air), 9, dt) * (1 - w.drift)
	local rush = smooth(8, 27, s.speed) -- how far into the attack crouch
	local rest = w.rest

	-- Over rough ground the weight never sits still: a slow shift from side to side that grows with speed.
	local restless = math.sin((self.clock or 0) * 3.1) * math.sin((self.clock or 0) * 1.3 + 1) * rush * stay * (1 - w.drift)
	-- Hips (height, back) and how far the chest folds forward: start from coasting, then lean on whatever is happening.
	-- (This torso is short: with the hips low the shoulders end up under the bars. Low means folded, hips high and back.)
	local y, z, fold = mix(0.84, 0.82, rush), mix(0.18, 0.38, rush), mix(0.34, 0.9, rush)
	local function toward(k, y1, z1, f1) y, z, fold = mix(y, y1, k), mix(z, z1, k), mix(fold, f1, k) end
	toward(rest, 0.8, 0.27, 0.2)
	toward(w.sprint, 0.86, 0.04, 0.68)
	toward(brake, 0.76, 0.42, 0.62)
	toward(w.manual, 0.8, 0.46, 0.3)
	toward(w.drift, 0.72, 0.27, 0.74)
	toward(w.grind, 0.7, 0.25, 0.6)
	toward(w.air, 0.82, 0.24, 0.62)
	toward(self:ease("tuckPose", tuck, 11, dt), 0.85, 0.46, 1.12)
	toward(curl, 0.74, 0.2, 1.05)
	y += math.clamp(s.trickFeet, 0, 1) * 0.12
	-- Legs reach for the ground on the way down, and fold when it arrives.
	y += w.air * (1 - tuck) * smooth(3, 10, -s.vy) * 0.07 - math.max(0, w.squash - tuck * 0.7) * 0.2 - math.min(0, w.squash) * 0.32 - w.drop
		- w.air * (1 - tuck) * smooth(1, 6, s.vy) * 0.09 - self:ease("load", w.lip, 16, dt) * 0.12
	fold += math.max(0, w.squash - tuck * 0.6) * 0.22 + math.min(0, w.squash) * 0.5 + w.lip * 0.16
	-- Weight arrives late and overshoots a little.
	y = self:spring("hipY", y, 21, 0.62, dt)
	z = self:spring("hipZ", z, 12, 0.72, dt)
	fold = self:spring("fold", fold, 13, 0.66, dt)
	-- The trail comes up through the bars at speed.
	self.clock = (self.clock or 0) + dt
	local buzz = smooth(16, 36, s.speed) * stay * (1 - 0.6 * tuck) * 0.008
	y += (math.sin(self.clock * 57) + math.sin(self.clock * 83)) * buzz * 0.5 + (s.bobTarget or 0) * 1.3

	-- Arms push down on the bars, never hang from them: the shoulders stay over the grips, but for the moment of a landing.
	local tall = self.body.torso / S
	local least = 1.27 - 0.2 * math.max(0, w.squash - tuck * 0.7) - 0.06 * curl
	if y + tall * math.cos(fold) < least then
		y = math.max(y, least - tall * 0.94)
		fold = math.acos(math.clamp((least - y) / tall, -1, 1))
	end

	-- In a turn the bike goes over and the rider stays up: hips out over the outside pedal, chest level, inside knee open.
	local lean = w.carve * stay
	local x = math.sin(w.hip) * -0.13 * stay + restless * 0.035 - 0.05 * inside * w.drift + math.cos(self.crank) * w.sprint * 0.065
	local level = lean * mix(mix(0.7, 0.5, w.fast), 0.72, w.drift) + w.sway * 0.9 - restless * 0.07
	local twist = (s.driftAngle + s.railYaw) * 0.32 + s.whip * PHYS.whipYaw * (1 - w.scrub) * 0.5 - (s.steer * 0.12 + lean * 0.22) * (1 - w.drift)
	if self.reach and self.reach.k > 0 then
		local to = base:PointToObjectSpace(self.reach.at)
		twist -= math.clamp(to.X, -1, 1) * 0.55 * self.reach.k
		level -= math.clamp(to.X, -1, 1) * 0.35 * self.reach.k
	end
	local hips = CFrame.Angles(0, twist * 0.35, 0) * CFrame.Angles(0, 0, level * 0.4 + s.trickRoll * 0.25) * CFrame.Angles(-fold * 0.42, 0, 0)
	local spine = CFrame.Angles(-fold * 0.58, 0, 0) * CFrame.Angles(0, twist * 0.65, level * 0.6)

	-- Eyes on the way ahead, level with the horizon, turning into the corner before the bike does.
	local ahead = base.Rotation:Inverse() * CFrame.fromOrientation(s.pitch * 0.45 - 0.05 - 0.12 * tuck, s.heading - s.steer * 0.3 - w.carve * 0.55, 0)
	local chest = hips * spine
	local spin = math.max(math.abs(s.trickPitch), math.abs(s.trickYaw), math.abs(s.trickRoll))
	local head = chest:Lerp(ahead, (1 - smooth(0.5, 1.4, spin)) * 0.95)
	local _, bend = chest:ToObjectSpace(head):ToAxisAngle()
	if bend > 1.25 then head = chest:Lerp(head, 1.25 / bend) end

	local out = {}
	-- A tabletop, a barspin or a tailwhip takes hands or feet off the bike. A slide puts the inside foot out.
	local wide = mix(0.4, 0.75, rush) + 0.15 * w.drift - 0.75 * tuck
	for side, name in { [-1] = "LeftHand", [1] = "RightHand" } do
		local grip = groups.fork * ((axis.bars + Vector3.new(side * 0.34, 0.06, 0.05)) * S)
		local free = Vector3.new(side * 0.72, 1.5, -0.25) * S
		-- One hand lets go first and the other catches first.
		local off = smooth(if side == -1 then 0 else 0.25, if side == -1 then 0.75 else 1, s.trickHands)
		local arm = self.reach
		if arm and arm.k > 0 then
			-- One arm goes out for something: the one on its side.
			local to = base:PointToObjectSpace(arm.at)
			if (to.X > 0) == (side == 1) then grip = grip:Lerp(to, arm.k) end
		end
		-- Elbows out and up, the one on the outside of the turn higher.
		out[name] = { at = grip:Lerp(free, off):Lerp(Vector3.new(side * 1.05, 1.62, 0.1) * S, math.clamp(s.arms, 0, 1)), pole = Vector3.new(side * math.max(-0.05, wide), -0.85 + 0.25 * rush - 0.5 * tuck - side * lean * 0.7, 0.35) }
	end
	for side, name in { [-1] = "LeftFoot", [1] = "RightFoot" } do
		local on, flat = feet[side], 0.12 * (1 - w.turning) + math.sin(self.crank) * side * 0.22 * w.turning
		local dab = if side == inside then smooth(0.4, 0.9, self:ease("dab" .. side, w.drift, 7, dt)) * stay else 0
		if side == -1 then dab = math.max(dab, rest) end
		local floor = Vector3.new(side * mix(0.62, 0.36, rest), 0.02 + RAIL.footUp * w.grind + 0.35 * math.tan(math.min(0.8, math.abs(s.lean))) * (1 - rest), mix(-0.34, 0.12, rest))
		if dab > 0 then on = on:Lerp(floor, dab) end
		-- A tailwhip kicks one leg out and tucks the other up out of the frame's way.
		on = on:Lerp(if side == 1 then Vector3.new(0.62, 0.66, 0.2) else Vector3.new(-0.3, 0.78, 0.42), math.clamp(s.trickFeet, 0, 1) * (1 - dab))
		local turn = CFrame.Angles(flat * (1 - dab), side * -0.18, 0)
		-- The inside knee opens toward the turn.
		local open = 0.42 + 0.2 * rush + math.max(0, side * lean) * 1.3 + 0.3 * curl
		out[name] = { at = on * S + turn:VectorToWorldSpace(Vector3.new(0, self.body.sole + 0.06, 0)), pole = Vector3.new(side * open, 0.25, -1), turn = turn }
	end

	-- Never higher than the legs can hold.
	local seat = Vector3.new(x, y, z) * S
	for _ = 1, 2 do
		for side, name in { [-1] = "LeftFoot", [1] = "RightFoot" } do
			local joint = seat + hips:VectorToWorldSpace(Vector3.new(side * 0.5, 0, 0))
			local over = joint - out[name].at
			local reach = self.body.leg * 0.985
			if over.Magnitude > reach and s.trickFeet < 0.3 and not (name == "LeftFoot" and rest > 0.3) then
				local flat = Vector3.new(over.X, 0, over.Z).Magnitude
				seat -= Vector3.new(0, over.Y - math.sqrt(math.max(0, reach * reach - flat * flat)), 0)
			end
		end
	end

	if w.bail > 0 then return self:thrown(s, w.bail, base) end
	self.flung = nil
	out.pelvis, out.spine, out.head = CFrame.new(seat) * hips, spine, head
	return base, out
end

--- Off the bike: over the bars, arms and legs going everywhere, clear of the bike's own tumble.
function Rig:thrown(s, t, base)
	if not self.flung then
		local v = Vector3.new(s.vx, 0, s.vz) * 0.35
		self.flung = { from = Units.at(s.x, s.y, s.z), v = if v.Magnitude > 9 then v.Unit * 9 else v, heading = s.heading, side = if math.random() < 0.5 then -1 else 1 }
	end
	local f = self.flung
	local up = math.max(0.25, 0.95 + 3.4 * t - 6.2 * t * t)
	local frame = CFrame.new(f.from + (f.v * t + Vector3.new(0, up, 0)) * S) * CFrame.Angles(0, f.heading, 0) * CFrame.Angles(-1.1 - t * 7.5, 0, f.side * t * 2.4)
	local out = { pelvis = ID, spine = CFrame.Angles(math.sin(t * 13) * 0.35 - 0.2, math.sin(t * 9) * 0.3, 0), head = CFrame.Angles(math.sin(t * 11) * 0.3, 0, 0) }
	for i, name in { "LeftHand", "RightHand", "LeftFoot", "RightFoot" } do
		local side, arm = if i % 2 == 1 then -1 else 1, i < 3
		local a = t * (12 + i) + i * 1.7
		out[name] = if arm then { at = Vector3.new(side * (2.1 + 0.3 * math.sin(a)), 1.9 + 0.9 * math.sin(a), 0.7 * math.cos(a)), pole = Vector3.new(side, 0, 0.6) }
			else { at = Vector3.new(side * (0.9 + 0.3 * math.sin(a)), -1.35, 0.8 * math.sin(a)), pole = Vector3.new(side * 0.4, 0, -1) }
	end
	return frame, out
end

--- Two tight dark ovals under the tyres, which is what makes them look planted, and one under the bike in the air
--- that shows where it will come down. `ground` gives the height and slope under a point.
function Rig:shade(s, course)
	if not self.blobs then
		self.blobs = {}
		for i = 1, 3 do
			local p = Instance.new("Part")
			p.Name, p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.CastShadow = "Contact", true, false, false, false, false
			p.Material, p.Color, p.Size = Enum.Material.Neon, Color3.fromRGB(20, 18, 44), Vector3.one
			local m = Instance.new("SpecialMesh")
			m.MeshType, m.Scale, m.Parent = Enum.MeshType.Sphere, Vector3.new(0.2, 0.09, 0.5) * S, p
			p.Parent = self.model
			self.blobs[i] = { part = p, mesh = m }
		end
	end
	local ahead = Vector3.new(-math.sin(self.facing), 0, -math.cos(self.facing))
	local function lay(b, p, w, l, clear)
		local hit = course:groundAt(p.X, p.Z, p.Y + 0.4, self.hit or {})
		self.hit = hit
		local up = Vector3.new(hit.nx, hit.ny, hit.nz)
		b.mesh.Scale = Vector3.new(w, 0.09, l) * S
		b.part.CFrame = CFrame.lookAlong(Vector3.new(p.X, hit.h + 0.05, p.Z) * S, ahead - up * ahead:Dot(up), up)
		b.part.Transparency = clear(p.Y - hit.h)
	end
	-- Where a leaned tyre really touches, not under its axle.
	for i, wheel in { self.rear, self.front } do
		lay(self.blobs[i], (wheel - self.up * 0.36 * S) / S, 0.2, 0.5, function(gap) return 0.38 + 0.62 * smooth(0.02, 0.35, gap) end)
	end
	lay(self.blobs[3], (self.rear + self.front) / 2 / S - Vector3.new(0, 0.36, 0), 0.8, 1.7, function(gap) return 1 - 0.24 * smooth(0.25, 0.7, gap) * (1 - smooth(5, 14, gap)) end)
end

--- The joints take the pose when the engine is about to move them.
function Rig:apply() if self.body then self.body:apply() end end

function Rig:destroy()
	self.model:Destroy()
end

return Rig
