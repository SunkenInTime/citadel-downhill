-- One rider: the modelled bike, posed piece by piece, with the player's own avatar on it. Hands and feet are
-- held to the bars and pedals by IKControls, so any R15 body and outfit fits. How bike and body move is the web
-- game's RiderView: the same springs, the same numbers (Engine.Posture), on one rigid torso.
local Units = require(game:GetService("ReplicatedStorage").Park.Units)
local Meshes = require(script.Parent.Meshes)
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
	local self = setmetatable({ player = player, parts = {}, frames = {}, controls = {}, crank = 0, off = 0, joint = 0, bob = 0, bobV = 0, eased = {}, springs = {} }, Rig)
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
	self.grips = {}
	for _, name in { "LeftHand", "RightHand", "LeftFoot", "RightFoot" } do
		local a = Instance.new("Attachment")
		a.Name, a.Parent = name, self.holder
		self.grips[name] = a
	end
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
		label.Text = if n > 1 then `<font color="#FFD23C">x{n}</font>\n{who}` else who
	end
	self.name()
	model.Parent = workspace
	return self
end

function Rig:attach(character)
	self.character = character
	character:GetAttributeChangedSignal("Chain"):Connect(self.name)
	self.name()
	self.root = character:WaitForChild("HumanoidRootPart", 10)
	local humanoid = character:WaitForChild("Humanoid", 10)
	if not self.root or not humanoid then return end
	humanoid.PlatformStand = true
	-- How high the root stands over the feet, in metres: what the legs of this body can reach.
	self.stand = (humanoid.HipHeight + self.root.Size.Y / 2) / S
	for _, p in character:GetDescendants() do if p:IsA("BasePart") then p.CanCollide, p.CanQuery, p.CanTouch = false, false, false end end
	humanoid:WaitForChild("Animator", 10)
	for limb, chain in { LeftHand = "LeftUpperArm", RightHand = "RightUpperArm", LeftFoot = "LeftUpperLeg", RightFoot = "RightUpperLeg" } do
		local tip, start = character:WaitForChild(limb, 5), character:WaitForChild(chain, 5)
		if not tip or not start then continue end
		local ik = Instance.new("IKControl")
		ik.Name, ik.Type, ik.SmoothTime = limb, Enum.IKControlType.Position, 0
		ik.EndEffector, ik.ChainRoot, ik.Target = tip, start, self.grips[limb]
		-- Elbows down and out, knees forward: how anybody sits on a bike.
		local side, arm = if string.sub(limb, 1, 4) == "Left" then -1 else 1, string.find(limb, "Hand") ~= nil
		local pole = Instance.new("Attachment")
		pole.Name, pole.Position, pole.Parent = limb .. "Pole", (if arm then Vector3.new(side * 0.95, 0.55, 0.5) else Vector3.new(side * 0.5, 1.5, -1.6)) * S, self.holder
		ik.Pole = pole
		ik.Parent = humanoid
		self.controls[limb] = ik
	end
end

local function lift(f, k) return CFrame.new(f * S) * k * CFrame.new(-f * S) end

local TAU, LEVEL = math.pi * 2, math.pi / 2
local STEER = Vector3.new(0, 0.95105654, 0.309017)
local function mix(a, b, k) return a + (b - a) * k end
local function smooth(a, b, x) local t = math.clamp((x - a) / (b - a), 0, 1) return t * t * (3 - 2 * t) end
local function wrap(x) return (x + math.pi) % TAU - math.pi end
local function unweight(v) return v * v / (v * v + MOTION.lightRate * MOTION.lightRate) end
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
	if s.pedal > 0.5 then
		self.off *= math.exp(-7 * dt)
		self.crank = s.pedalPhase + self.off
		return
	end
	local to
	if s.drift > 0.5 and math.abs(s.driftAngle) > 0.12 then to = if s.driftAngle > 0 then 0 else math.pi
	else
		local a, b = wrap(LEVEL - self.crank), wrap(LEVEL + math.pi - self.crank)
		to = self.crank + (if math.abs(a) <= math.abs(b) then a else b)
		to += wrap((if lean > 0 then 0 else math.pi) - to) * smooth(BODY.pedalLean[1], BODY.pedalLean[2], math.abs(lean)) * BODY.pedalDrop
	end
	self.crank += wrap(to - self.crank) * (1 - math.exp(-8 * dt))
	self.off = wrap(self.crank - s.pedalPhase)
end

--- `s` is the physics' own snapshot, in metres and radians.
function Rig:pose(s, elapsed)
	local here = Vector3.new(s.x, s.y, s.z)
	local reset = not self.last or (here - self.last).Magnitude > MOTION.teleport
	self.last = here
	local dt = if reset then 0 else math.min(elapsed, 0.1)
	if reset then self.bob, self.bobV, self.off, self.joint, self.crank = 0, 0, 0, 0, LEVEL end
	local manual, air = self:ease("manual", s.manual, 9, dt), self:ease("air", s.air, 10, dt)
	local pedal, grind = self:ease("pedal", if s.pedal > 0.5 then 1 else 0, 9, dt), self:ease("grind", s.grind, 12, dt)
	local drift = self:ease("drift", if s.drift > 0.5 then math.min(1, math.abs(s.driftAngle) / 0.32) else 0, 10, dt)
	local fast = smooth(BODY.sepSpeed[1], BODY.sepSpeed[2], s.speed)
	-- The bike rolls after the physics' lean, the hips after the bike, the shoulders ahead of both.
	local carve, rollV = self:spring("roll", s.lean, MOTION.roll[1], MOTION.roll[2], dt)
	local shoulder = self:spring("shoulder", s.lean, MOTION.shoulder[1], MOTION.shoulder[2], dt)
	local hip, hipV = self:spring("hip", carve, mix(MOTION.hip[1], MOTION.hip[2], fast) * (if s.air > 0.5 then MOTION.hipAir else 1), MOTION.hipZeta, dt)
	local bars = self:spring("bars", s.steerAngle, MOTION.bars[1], MOTION.bars[2], dt)

	-- ---- the bike
	local railSlide = grind * math.min(1, math.abs(s.railYaw) / RAIL.slideFull)
	local scrub = s.scrub * (1 - TRICK.scrubYaw)
	local yaw = s.heading - s.driftAngle - s.railYaw
	local ahead = mix(DRIFT.pivotFwd, -axis.front.Z, grind)
	local dip = grind * math.asin(math.min(1, RAIL.rearDrop * s.railScrape / (axis.rear.Z - axis.front.Z)))
	self.joint = (self.joint + s.speed * dt / GRIND.jointPitch) % 1
	local knock = grind * (1 + RAIL.knockSlide * railSlide) * math.exp(-self.joint * 5) * math.sin(math.min(1, self.joint * 6) * math.pi)
	-- A slide turns the bike about its front tyre, so the back steps out.
	local at = Units.at(s.x + ahead * (math.sin(yaw) - math.sin(s.heading)), s.y + knock * RAIL.knock + axis.front.Z * math.sin(dip), s.z + ahead * (math.cos(yaw) - math.cos(s.heading)))
	local bail = s.bailTime or 0
	local turn = if bail > 0 then CFrame.fromOrientation(bail * 7, bail * 2, bail * 5)
		else CFrame.fromOrientation(s.trickPitch, s.trickYaw - s.whip * PHYS.whipYaw * (1 - scrub) + s.revertYaw, -s.trickRoll - s.whip * PHYS.whipRoll * (1 + scrub))
	local base = CFrame.new(at) * CFrame.fromOrientation(s.pitch * 0.85 + dip + (if self.joint < 0.5 then knock else -knock) * RAIL.knockPitch, yaw, -carve) * lift(Vector3.new(0, PIVOT, 0), turn)
	self:cranks(s, hip * (1 - air) * (1 - grind), dt)
	-- Suspension: the frame sinks, the wheels stay on the ground.
	local squash = math.clamp(s.squash, -0.5, 1.25)
	local drop = squash * TRAVEL
	local spin = CFrame.Angles(-s.wheelSpin, 0, 0)
	local tail = lift(Vector3.new(0, 0.6, -0.35), CFrame.fromAxisAngle(STEER, s.trickFrame))
	local groups = { frame = tail * CFrame.new(0, -drop * S, 0), rear = tail * lift(axis.rear, spin) }
	groups.fork = groups.frame * lift(axis.head, CFrame.fromAxisAngle(STEER, bars + s.trickFork + (s.driftAngle + s.railYaw) * DRIFT.forkFollow - s.whip * 0.3 - s.trickFrame))
	groups.front = groups.fork * CFrame.new(0, drop * 1.15 * S, 0) * lift(axis.front, spin)
	groups.crank = groups.frame * lift(axis.crank, CFrame.Angles(-self.crank, 0, 0))
	local feet = {}
	for side, name in { [-1] = "PedalL", [1] = "PedalR" } do
		local a = -self.crank + (if side == 1 then math.pi else 0)
		local spindle = axis.crank + Vector3.new(side * 0.24, math.sin(a) * 0.17, math.cos(a) * 0.17)
		groups[name] = groups.frame * CFrame.new(spindle * S)
		feet[side] = groups[name].Position / S
	end
	local cfs = table.create(#self.parts)
	for i, f in self.frames do cfs[i] = base * groups[f.group] * f.cf end
	workspace:BulkMoveTo(self.parts, cfs, Enum.BulkMoveMode.FireCFrameChanged)
	self.holder.CFrame = base

	-- ---- the body
	local slide = math.max(drift, railSlide)
	local inside = if s.driftAngle + s.railYaw < 0 then -1 else 1
	local brake = self:ease("brake", s.brake * smooth(1.5, 7, s.speed) * (1 - s.air), 8, dt) * (1 - slide)
	local chute = self:ease("chute", smooth(0.17, 0.5, -s.pitch) * (1 - s.air), 6, dt) * (1 - manual)
	local tuck, curl, stay = s.tuck, s.trickCurl, 1 - air
	local stand, sprint = (1 - pedal) * (1 - manual), pedal * (1 - smooth(7, 14, s.speed))
	local go = math.max(smooth(3.5, 15, s.speed), tuck, chute, air, slide, curl, grind)
	local rock, square = math.sin(self.crank) * sprint, grind * (1 - railSlide)
	local light, settle = unweight(rollV), unweight(hipV)
	local h = math.min(dt, 0.05)
	self.bobV += (((s.bobTarget or 0) - self.bob) * 90 - self.bobV * 14) * h
	self.bob += self.bobV * h
	local out = mix(mix(mix(BODY.hipOut[1], BODY.hipOut[2], fast), RAIL.hipOut, grind), 0.05, math.max(slide, air))
	local px = 0.035 * rock - 0.03 * inside * slide - math.sin(hip) * out
	local py = self.bob - knock * RAIL.knock - 0.005 * stand * go + 0.06 * sprint - 0.09 * tuck - drop - 0.045 * math.max(0, squash) + 0.03 * math.min(0, squash)
		- 0.03 * air - 0.07 * curl - 0.03 * slide - 0.03 * manual - 0.085 * brake - 0.04 * chute + (MOTION.light * light - MOTION.settle * settle) * stay
		- RAIL.crouch[1] * square * (1 - 0.6 * tuck)
	local pz = 0.07 * stand * go + 0.05 * pedal * smooth(22, 30, s.speed) - 0.08 * sprint + 0.1 * tuck + 0.04 * air + 0.03 * curl + 0.05 * slide + 0.2 * manual + 0.25 * brake + 0.19 * chute + RAIL.crouch[2] * square
	local bend = 0.13 * stand * (1 - go) - 0.26 * stand * go - 0.1 * pedal * (1 - sprint) * smooth(8, 20, s.speed) - 0.15 * pedal * smooth(22, 30, s.speed) - 0.18 * sprint - 0.3 * tuck
		- 0.08 * math.max(0, squash - tuck * 0.6) - 0.06 * air - 0.25 * curl - 0.06 * slide + 0.2 * manual - 0.1 * brake + 0.06 * chute - MOTION.settlePitch * settle * stay
		- RAIL.crouch[3] * square * (1 - 0.5 * tuck)
	-- The body stays out of part of the bike's lean: hips by less, chest by more. This torso takes the middle.
	local apart = 1 - mix(mix(BODY.sep[1], BODY.sep[2], fast), RAIL.counter, grind)
	local chest = (carve - shoulder * apart) * stay
	local hips = (carve - hip * apart) * stay * BODY.sepHips
	local roll = 0.07 * rock + mix(mix(hips, chest, 0.7), carve * 0.22, math.max(slide, air)) + s.trickRoll * 0.3 + s.whip * PHYS.whipRoll * 0.5
	local twist = (s.driftAngle + s.railYaw) * 0.3 + s.whip * PHYS.whipYaw * (1 - scrub) * 0.55

	-- A tabletop, a barspin or a tailwhip takes hands or feet off the bike. A slide puts the inside foot out.
	for side, name in { [-1] = "LeftHand", [1] = "RightHand" } do
		local grip = groups.fork * ((axis.bars + Vector3.new(side * 0.36, 0.03, 0.02)) * S)
		self.grips[name].Position = grip:Lerp(Vector3.new(side * 0.75, 1.75, -0.1) * S, math.clamp(s.trickHands, 0, 1))
	end
	for side, name in { [-1] = "LeftFoot", [1] = "RightFoot" } do
		local on = feet[side] + Vector3.new(0, 0.1, 0.02)
		local dab = if side == inside then smooth(0.35, 0.8, slide) * (1 - air) else 0
		if dab >= s.trickFeet then on = on:Lerp(Vector3.new(side * 0.46, 0.14 + RAIL.footUp * grind + 0.4 * math.tan(math.min(0.9, math.abs(s.lean))), -0.3), dab)
		else on = on:Lerp(Vector3.new(side * 0.34, 0.75, 0.3), math.clamp(s.trickFeet, 0, 1)) end
		self.grips[name].Position = on * S
	end
	if self.root then
		local tall = (self.stand or 0.94) * 0.9
		-- Bends and leans from the hips, which is where the rider pivots.
		local seat = CFrame.new(Vector3.new(px, 0.3 + tall - 0.1 + py, 0.1 + pz) * S)
		self.root.CFrame = base * seat * CFrame.Angles(0, twist, 0) * CFrame.Angles(0, 0, roll) * CFrame.Angles(-0.2 + bend, 0, 0) * CFrame.new(0, 0.1 * S, 0)
	end
end

function Rig:destroy()
	self.model:Destroy()
	for _, ik in self.controls do ik:Destroy() end
end

return Rig
