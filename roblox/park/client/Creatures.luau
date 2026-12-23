-- Eggs, baby dragons and their mother, put together from rigid modelled pieces and moved by code.
local Park = game:GetService("ReplicatedStorage").Park
local Units, Eggs = require(Park.Units), require(Park.Eggs)
local Meshes = require(script.Parent.Meshes)
local Joints = require(script.Parent.Joints)
local S = Units.studs
local Creatures = {}
local ID = CFrame.identity
local function v(t) return Vector3.new(t[1], t[2], t[3]) * S end

-- ---- a puppet: pieces that each follow a named frame
local Puppet = {}
Puppet.__index = Puppet
function Puppet.new(parent, name)
	local model = Instance.new("Model")
	model.Name, model.Parent = name, parent
	return setmetatable({ model = model, parts = {}, keys = {}, offs = {}, cfs = {} }, Puppet)
end
function Puppet:add(id, key, scale, tint, shadow)
	local p = Meshes.clone(id, ID, scale, tint)
	if not p then return nil end
	p.CastShadow = shadow ~= false
	p.Parent = self.model
	table.insert(self.parts, p)
	table.insert(self.keys, key)
	table.insert(self.offs, CFrame.new(Meshes.centers[id] * (scale or 1)))
	return p
end
function Puppet:move(frames)
	for i, key in self.keys do self.cfs[i] = frames[key] * self.offs[i] end
	workspace:BulkMoveTo(self.parts, self.cfs, Enum.BulkMoveMode.FireCFrameChanged)
end
function Puppet:show(on)
	if on == self.shown then return end
	self.shown = on
	self.model.Parent = if on then workspace else nil
end
function Puppet:destroy() self.model:Destroy() end
Creatures.Puppet = Puppet
function Creatures.ready(...)
	for _, id in { ... } do if not Meshes.parts[id] then return false end end
	return true
end

-- ---- eggs
local Egg = {}
Egg.__index = Egg
--- `scale` 1 is 0.9 m tall. With `rack`, the cradle and the ring of twelve warmth lights come along.
function Creatures.egg(family, scale, rack)
	if not Creatures.ready("EggShell", "EggMark" .. Eggs.families[family].pattern, "EggCradle") then return nil end
	local f = Eggs.families[family]
	local self = setmetatable({ family = family, scale = scale, puppet = Puppet.new(workspace, "Egg"), heat = -1 }, Egg)
	self.shell = self.puppet:add("EggShell", "egg", scale, f.shell)
	self.mark = self.puppet:add("EggMark" .. f.pattern, "egg", scale, f.mark, false)
	local light = Instance.new("PointLight")
	light.Color, light.Range, light.Brightness, light.Shadows, light.Parent = f.glow, 14, 0, false, self.shell
	self.light = light
	if rack then
		self.puppet:add("EggCradle", "rack", scale)
		self.pips = {}
		for i = 1, Eggs.notches do
			local p = Instance.new("Part")
			p.Name, p.Shape, p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.CastShadow = "Warmth", Enum.PartType.Ball, true, false, false, false, false
			p.Material = Enum.Material.SmoothPlastic
			p.Parent = self.puppet.model
			self.pips[i] = p
		end
	end
	return self
end
--- `cf` is where the egg stands, in studs. `rackAt` is the rack. `notches` lit, `pending` about to be.
function Egg:pose(cf, rackAt, notches, pending, now)
	self.puppet:move({ egg = cf, rack = rackAt or cf })
	local f = Eggs.families[self.family]
	local k = notches / Eggs.notches
	if self.heat ~= notches then
		self.heat = notches
		-- Warm from inside: the shell takes on the light, the pattern burns.
		self.shell.Color = f.shell:Lerp(f.glow, k * 0.55)
		self.mark.Color = f.mark:Lerp(Color3.new(1, 1, 1), k * 0.6)
		self.mark.Material = if notches >= 7 then Enum.Material.Neon else Enum.Material.SmoothPlastic
	end
	self.light.Brightness = k * 2.2 * (0.8 + 0.2 * math.sin((now or 0) * (3 + k * 9)))
	if self.pips and rackAt then
		-- An arc of lights round the back of the egg, bigger where the next grade begins.
		local parts, cfs = {}, {}
		for i, p in self.pips do
			local a = math.rad(212 - (i - 1) * (244 / (Eggs.notches - 1)))
			local big = i == 3 or i == 7 or i == 11
			local lit, soon = i <= notches, i <= notches + (pending or 0)
			local size = (if big then 0.115 else 0.075) * S * (if lit then 1.15 else 1)
			if p.Size.X ~= size then p.Size = Vector3.one * size end
			local grade = Eggs.grades[Eggs.gradeAt(math.max(i, 1))].color
			local look = if lit then 2 elseif soon then 1 else 0
			if p:GetAttribute("Look") ~= look or look == 1 then
				p:SetAttribute("Look", look)
				p.Material = if look > 0 then Enum.Material.Neon else Enum.Material.SmoothPlastic
				p.Color = if look == 2 then grade elseif look == 1 then Color3.new(1, 1, 1) else Color3.fromRGB(46, 42, 66)
				p.Transparency = if look == 1 then 0.25 + 0.5 * (math.sin((now or 0) * 18) * 0.5 + 0.5) else 0
			end
			parts[i] = p
			cfs[i] = rackAt * CFrame.new(math.cos(a) * 0.47 * S, (0.36 + math.sin(a) * 0.47) * S, 0.2 * S)
		end
		workspace:BulkMoveTo(parts, cfs, Enum.BulkMoveMode.FireCFrameChanged)
	end
end
function Egg:destroy() self.puppet:destroy() end

-- ---- baby dragons
local Baby = {}
Baby.__index = Baby
function Creatures.baby(key, size)
	local family, grade = math.ceil(key / 4), (key - 1) % 4 + 1
	local n = "Baby" .. family
	if not Creatures.ready(n .. "Body", n .. "Head", n .. "Face", n .. "WingR", n .. "WingL") then return nil end
	local f, g = Eggs.families[family], Eggs.grades[grade]
	local scale = g.scale * (size or 1)
	-- A better grade is bigger, brighter and trimmed in its own colour.
	local skin = f.shell:Lerp(f.glow, (grade - 1) * 0.16)
	local wing = if grade == 1 then f.mark else f.mark:Lerp(g.color, 0.35 + grade * 0.12)
	local self = setmetatable({ key = key, family = family, grade = grade, scale = scale, puppet = Puppet.new(workspace, "Baby"), j = Joints.babies[family], blink = 0 }, Baby)
	self.puppet:add(n .. "Body", "body", scale, skin)
	self.puppet:add(n .. "Belly", "body", scale, nil, false)
	self.puppet:add(n .. "Head", "head", scale, skin)
	self.puppet:add(n .. "Face", "head", scale, nil, false)
	self.puppet:add(n .. "WingR", "right", scale, wing)
	self.puppet:add(n .. "WingL", "left", scale, wing)
	if grade == 4 then
		local spark = Instance.new("ParticleEmitter")
		spark.Texture, spark.Rate, spark.Lifetime, spark.Speed = "rbxasset://textures/particles/sparkles_main.dds", 5, NumberRange.new(0.5, 0.9), NumberRange.new(0.5, 2)
		spark.Size, spark.Color, spark.LightEmission, spark.LightInfluence = NumberSequence.new(0.35, 0), ColorSequence.new(g.color), 0.7, 0
		spark.SpreadAngle, spark.Parent = Vector2.new(180, 180), self.puppet.parts[1]
	end
	return self
end
--- `cf` where it stands or hovers. `flap` 0 folded .. 1 flying, `look` a world point, `now` in seconds.
function Baby:pose(cf, now, flap, look, squash)
	local j, k = self.j, self.scale
	local body = cf * CFrame.Angles(math.sin(now * 2.1) * 0.03, 0, math.sin(now * 1.7) * 0.03)
	local head = body * CFrame.new(v(j.head) * k)
	if look then
		local to = head:PointToObjectSpace(look)
		local yaw = math.clamp(math.atan2(-to.X, -to.Z), -1, 1)
		local pitch = math.clamp(math.atan2(to.Y, math.sqrt(to.X * to.X + to.Z * to.Z)), -0.5, 0.7)
		self.yaw = (self.yaw or 0) + (yaw - (self.yaw or 0)) * 0.12
		self.tilt = (self.tilt or 0) + (pitch - (self.tilt or 0)) * 0.12
		head *= CFrame.Angles(0, self.yaw, 0) * CFrame.Angles(self.tilt, 0, math.sin(now * 0.9) * 0.12)
	else head *= CFrame.Angles(math.sin(now * 1.9) * 0.06, math.sin(now * 0.7) * 0.25, 0) end
	local beat = math.sin(now * (6 + flap * 13)) * (0.12 + flap * 0.75) + (1 - flap) * 0.55
	self.puppet:move({ body = body, head = head,
		right = body * CFrame.new(v(j.wingR) * k) * CFrame.Angles(0, (1 - flap) * -0.7, beat),
		left = body * CFrame.new(v(j.wingL) * k) * CFrame.Angles(0, (1 - flap) * 0.7, -beat) })
end
function Baby:destroy() self.puppet:destroy() end

-- ---- the mother
local Mum = {}
Mum.__index = Mum
local NECK, TAIL = 4, 5
function Creatures.mother()
	if not Creatures.ready("MumBody", "MumNeck", "MumHead", "MumJaw", "MumWingInR", "MumWingInL", "MumWingOutR", "MumWingOutL", "MumTail", "MumTailTip", "MumLegR", "MumLegL", "MumArmR", "MumArmL") then return nil end
	local p = Puppet.new(workspace, "Mother")
	local self = setmetatable({ puppet = p, j = Joints.mother, phase = 0, bend = {}, swing = {} }, Mum)
	p:add("MumBody", "body")
	for i = 1, NECK do p:add("MumNeck", "neck" .. i, self.j.neckScale[i]) end
	p:add("MumHead", "head")
	p:add("MumJaw", "jaw")
	for _, s in { "R", "L" } do
		p:add("MumWingIn" .. s, "in" .. s)
		p:add("MumWingOut" .. s, "out" .. s)
		p:add("MumLeg" .. s, "leg" .. s)
		p:add("MumArm" .. s, "arm" .. s)
	end
	for i = 1, TAIL do p:add("MumTail", "tail" .. i, self.j.tailScale[i]) end
	p:add("MumTailTip", "tip")
	for i = 1, NECK do self.bend[i] = Vector2.zero end
	for i = 1, TAIL do self.swing[i] = Vector2.zero end
	return self
end
--- `pose`: flap (0 folded, 1 full beats), beat (beats a second), jaw (0..1), look (world point), curl (0..1 asleep),
--- claws (0..1 reaching down), glide (0..1 wings held still).
function Mum:pose(root, dt, pose)
	local j, f = self.j, { body = root }
	self.phase += dt * (pose.beat or 1.1) * math.pi * 2
	local curl, flap = pose.curl or 0, pose.flap or 1
	-- Neck: every joint takes its share of the turn toward what she is looking at. Asleep it wraps round her side.
	local base = root * CFrame.new(v(j.neck))
	local yaw, pitch = 0, 0.18
	if pose.look then
		local to = base:PointToObjectSpace(pose.look)
		yaw = math.clamp(math.atan2(-to.X, -to.Z), -1.9, 1.9)
		pitch = math.clamp(math.atan2(to.Y, math.sqrt(to.X * to.X + to.Z * to.Z)), -1.1, 1.1)
	end
	yaw = yaw * (1 - curl) + 2.5 * curl
	pitch = pitch * (1 - curl) - 0.5 * curl
	local at = base
	for i = 1, NECK do
		local k = 1 - math.exp(-dt * (9 - i))
		self.bend[i] = self.bend[i]:Lerp(Vector2.new(yaw, pitch) / (NECK + 1), k)
		local arch = (if i == 1 then 0.32 elseif i == NECK then -0.3 else 0) * (1 - curl)
		at *= CFrame.Angles(0, self.bend[i].X, 0) * CFrame.Angles(self.bend[i].Y + arch, 0, 0)
		f["neck" .. i] = at
		at *= CFrame.new(0, 0, -j.neckStep[i] * S)
	end
	f.head = at * CFrame.Angles(0, self.bend[NECK].X, 0) * CFrame.Angles(self.bend[NECK].Y - (pose.jaw or 0) * -0.18, 0, 0)
	f.jaw = f.head * CFrame.new(v(j.jaw)) * CFrame.Angles(-(pose.jaw or 0) * 0.55, 0, 0)
	-- Wings: the hand follows the arm a little late, which is what makes it a wingbeat and not a hinge.
	local glide = pose.glide or 0
	local up = math.sin(self.phase) * 0.62 * (1 - glide) * flap + 0.14 * flap
	local late = math.sin(self.phase - 1.0) * 0.72 * (1 - glide) * flap - 0.1 * flap
	for s, side in { R = 1, L = -1 } do
		local fold = 1 - flap
		local shoulder = root * CFrame.new(v(j["wing" .. s])) * CFrame.Angles(0, side * -1.05 * fold, 0) * CFrame.Angles(0, 0, side * (up - 0.35 * fold))
		f["in" .. s] = shoulder
		f["out" .. s] = shoulder * CFrame.new(v(j["wrist" .. s])) * CFrame.Angles(0, side * -1.7 * fold, 0) * CFrame.Angles(0, 0, side * late)
		local reach = pose.claws or 0
		f["leg" .. s] = root * CFrame.new(v(j["leg" .. s])) * CFrame.Angles(-reach * 1.0 - curl * 0.2, 0, 0)
		f["arm" .. s] = root * CFrame.new(v(j["arm" .. s])) * CFrame.Angles(-reach * 0.5 + math.sin(self.phase * 0.5 + side) * 0.05, 0, 0)
	end
	-- Tail: a slow wave running down it, wound round her when she sleeps.
	at = root * CFrame.new(v(j.tail))
	for i = 1, TAIL do
		local wave = Vector2.new(math.sin(self.phase * 0.5 - i * 0.8) * 0.13 * (1 - curl) - 0.52 * curl, math.sin(self.phase - i * 0.6) * 0.07 * (1 - curl))
		self.swing[i] = self.swing[i]:Lerp(wave, 1 - math.exp(-dt * 7))
		at *= CFrame.Angles(self.swing[i].Y, self.swing[i].X, 0)
		f["tail" .. i] = at
		at *= CFrame.new(0, 0, j.tailStep[i] * S)
	end
	f.tip = at
	self.frames = f
	self.puppet:move(f)
end
return Creatures
