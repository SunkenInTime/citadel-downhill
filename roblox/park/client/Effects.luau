-- What the tyres throw up, the wind going past, and the sparkle on rewards. Square flecks, to match a world
-- made of flat planes. Everything about speed starts gently and saturates before it hides the road.
local Units = require(game:GetService("ReplicatedStorage").Park.Units)
local S = Units.studs
local Effects = {}
Effects.__index = Effects
local FLECK, PUFF, SHINE = "rbxasset://textures/particles/SquareParticle.png", "rbxasset://textures/particles/smoke_main.dds", "rbxasset://textures/particles/sparkles_main.dds"
local span = NumberRange.new
local function fade(a, b) return NumberSequence.new({ NumberSequenceKeypoint.new(0, a), NumberSequenceKeypoint.new(1, b) }) end
local function smooth(a, b, x) local t = math.clamp((x - a) / (b - a), 0, 1) return t * t * (3 - 2 * t) end

function Effects.new(gui)
	local function anchor(name)
		local p = Instance.new("Part")
		p.Name, p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.CastShadow, p.Transparency, p.Size = name, true, false, false, false, false, 1, Vector3.one * 0.2
		p.Parent = workspace
		return p
	end
	-- One part rides at the back tyre, thrown the way the tyre throws; the other goes wherever something happened.
	local self = setmetatable({ tyre = anchor("Tyre"), spot = anchor("Spot"), flecks = 0, puffs = 0, lines = {}, gust = 0 }, Effects)
	local function emitter(part, props)
		local e = Instance.new("ParticleEmitter")
		e.Enabled, e.LightInfluence, e.Rotation, e.RotSpeed = false, 1, span(0, 360), span(-260, 260)
		for k, v in props do e[k] = v end
		e.Parent = part
		return e
	end
	local front = Enum.NormalId.Front
	self.dirt = emitter(self.tyre, { Texture = FLECK, Size = fade(0.19, 0.06), Lifetime = span(0.16, 0.34), Speed = span(9, 20), SpreadAngle = Vector2.new(13, 13), Acceleration = Vector3.new(0, -62, 0), EmissionDirection = front })
	self.dust = emitter(self.tyre, { Texture = PUFF, Size = fade(0.7, 2.6), Transparency = fade(0.72, 1), Lifetime = span(0.2, 0.42), Speed = span(3, 8), SpreadAngle = Vector2.new(18, 18), EmissionDirection = front })
	self.spark = emitter(self.tyre, { Texture = FLECK, Color = ColorSequence.new(Color3.fromRGB(255, 236, 150), Color3.fromRGB(255, 120, 40)), LightEmission = 1, LightInfluence = 0, Size = fade(0.3, 0), Lifetime = span(0.16, 0.36), Speed = span(16, 32), SpreadAngle = Vector2.new(24, 24), Acceleration = Vector3.new(0, -60, 0), EmissionDirection = front })
	self.star = emitter(self.spot, { Texture = SHINE, Color = ColorSequence.new(Color3.fromRGB(255, 220, 90)), LightEmission = 0.8, LightInfluence = 0, Size = fade(0.8, 0), Lifetime = span(0.15, 0.25), Speed = span(8, 16), SpreadAngle = Vector2.new(180, 180) })
	self.ring = emitter(self.spot, { Texture = FLECK, LightInfluence = 1, Size = fade(0.4, 0.1), Lifetime = span(0.22, 0.5), Speed = span(12, 26), SpreadAngle = Vector2.new(74, 74), Acceleration = Vector3.new(0, -70, 0), EmissionDirection = Enum.NormalId.Top })
	self.cloud = emitter(self.spot, { Texture = PUFF, Size = fade(1.4, 5), Transparency = fade(0.6, 1), Lifetime = span(0.3, 0.6), Speed = span(5, 12), SpreadAngle = Vector2.new(84, 84), Drag = 3, EmissionDirection = Enum.NormalId.Top })
	self.party = emitter(self.spot, { Texture = FLECK, LightInfluence = 0.3, Size = fade(0.9, 0.5), Lifetime = span(1.2, 2.4), Speed = span(40, 85), SpreadAngle = Vector2.new(50, 50), Acceleration = Vector3.new(0, -46, 0), Drag = 1.6, EmissionDirection = Enum.NormalId.Top })
	self.splash = emitter(self.spot, { Texture = FLECK, Color = ColorSequence.new(Color3.fromRGB(230, 250, 255), Color3.fromRGB(110, 205, 240)), Size = fade(1.5, 0.3), Lifetime = span(0.5, 1), Speed = span(24, 52), SpreadAngle = Vector2.new(35, 35), Acceleration = Vector3.new(0, -90, 0), EmissionDirection = Enum.NormalId.Top })
	-- A short, thin ribbon off the back tyre once a chain is going.
	local a, b = Instance.new("Attachment"), Instance.new("Attachment")
	a.Position, b.Position, a.Parent, b.Parent = Vector3.new(0, 0.25, 0), Vector3.new(0, 0.55, 0), self.tyre, self.tyre
	local t = Instance.new("Trail")
	t.Attachment0, t.Attachment1, t.Lifetime, t.LightEmission, t.LightInfluence, t.FaceCamera, t.Enabled = a, b, 0.08, 0.4, 0, true, false
	t.Transparency, t.WidthScale, t.Parent = fade(0.25, 1), fade(1, 0.2), self.tyre
	self.ribbon = t
	-- Wind: thin streaks in the outer part of the screen, running outwards from where the bike is going.
	local layer = Instance.new("Frame")
	layer.Name, layer.Size, layer.BackgroundTransparency, layer.ZIndex, layer.Parent = "Wind", UDim2.fromScale(1, 1), 1, 0, gui
	for i = 1, 12 do
		local f = Instance.new("Frame")
		f.AnchorPoint, f.BorderSizePixel, f.BackgroundTransparency, f.Visible, f.ZIndex = Vector2.new(0.5, 0.5), 0, 0, false, 0
		local g = Instance.new("UIGradient")
		g.Transparency = NumberSequence.new({ NumberSequenceKeypoint.new(0, 1), NumberSequenceKeypoint.new(0.75, 0.15), NumberSequenceKeypoint.new(1, 1) })
		g.Parent = f
		f.Parent = layer
		self.lines[i] = { frame = f, life = 0 }
	end
	self.layer = layer
	return self
end

--- What the ground is made of, for its colour.
local function soil(s)
	if s.stone then return Color3.fromRGB(196, 178, 160) end
	if s.y > 152 then return Color3.fromRGB(196, 214, 244) end
	if s.z < -940 then return Color3.fromRGB(240, 212, 156) end
	if s.z < -615 and s.z > -835 then return Color3.fromRGB(206, 184, 150) end
	return Color3.fromRGB(206, 128, 82)
end

--- `rear` is the drawn back wheel's axle in studs, `cam` the camera: what is thrown comes off what is seen.
function Effects:update(s, dt, chain, rear, cam, touch)
	local h, slip = s.heading, s.driftAngle or 0
	local contact = (rear or Units.at(s.x, s.y + 0.36, s.z)) - Vector3.new(0, 0.33 * S, 0)
	local back = Vector3.new(math.sin(h), 0, math.cos(h))
	local slide = if s.mode == "ground" then smooth(0.12, 0.5, math.abs(slip)) else 0
	-- Rolling throws a narrow fan straight back; sliding throws it out of the side the tyre is going.
	local out = Vector3.new(-back.Z, 0, back.X) * math.sign(slip) * -1
	local throw = (back:Lerp(out, slide * 0.75) + Vector3.new(0, 0.55 - slide * 0.15, 0)).Unit
	self.tyre.CFrame = CFrame.lookAlong(contact, throw)
	if s.mode == "ground" and s.speed > 5 then
		local rate = smooth(5, 24, s.speed) * 16 + smooth(24, 36, s.speed) * 8 + slide * 34 + (if s.braking then 12 else 0) + (if s.boostT > 0 then 16 else 0)
		if touch then rate *= 0.6 end
		self.flecks += rate * dt
		self.puffs += rate * dt * 0.28
		if self.flecks >= 1 then
			local n, c = math.floor(self.flecks), ColorSequence.new(soil(s))
			self.flecks -= n
			self.dirt.Color, self.dust.Color = c, c
			self.dirt:Emit(n)
		end
		if self.puffs >= 1 then self.puffs -= 1; self.dust:Emit(1) end
	end
	if s.mode == "grind" then self.spark:Emit(if math.random() < dt * 90 then 2 else 0) end
	self.ribbon.Enabled = chain >= 2 and s.speed > 6
	if chain >= 2 then
		self.ribbon.Color = ColorSequence.new(Color3.fromHSV((0.12 + chain * 0.07) % 1, 0.75, 1))
		self.ribbon.Lifetime = math.clamp(2.4 / math.max(6, s.speed), 0.05, 0.3)
	end
	self:wind(s, dt, cam, touch)
end

function Effects:wind(s, dt, cam, touch)
	self.gust = math.max(0, self.gust - dt / 0.6)
	local k = smooth(17, 34, s.speed) * (if s.mode == "air" then 0.6 else 1)
	k = if s.mode == "bail" then 0 else math.max(k, self.gust)
	local size = self.layer.AbsoluteSize
	local scale = self.layer.Parent:FindFirstAncestorWhichIsA("ScreenGui"):FindFirstChildWhichIsA("UIScale").Scale
	local mid = Vector2.new(size.X / 2, size.Y * 0.42)
	local snow = s.y > 152 and s.mode ~= "air"
	local most = math.floor((if touch then 6 else 12) * k + 0.5)
	for i, l in self.lines do
		if l.life <= 0 then
			if i <= most and math.random() < dt * 20 then
				local a = math.random() * math.pi * 2
				l.dir = Vector2.new(math.cos(a) * size.X, math.sin(a) * size.Y) * 0.5
				l.at, l.span = 0.66 + math.random() * 0.22, 0.12 + math.random() * 0.08
				l.life, l.long = l.span, 0.05 + math.random() * 0.06
			else
				l.frame.Visible = false
				continue
			end
		end
		l.life -= dt
		local t = 1 - math.max(0, l.life) / l.span
		local p = mid + l.dir * (l.at + t * 0.4)
		local f = l.frame
		f.Visible = true
		f.Position = UDim2.fromOffset(p.X / scale, p.Y / scale)
		f.Size = UDim2.fromOffset(l.long * size.X * (0.7 + 0.6 * k) / scale, (3 + 2.5 * k) / scale)
		f.Rotation = math.deg(math.atan2(l.dir.Y, l.dir.X))
		f.BackgroundColor3 = if snow then Color3.fromRGB(92, 122, 176) else Color3.new(1, 1, 1)
		f.BackgroundTransparency = 1 - (0.3 + 0.3 * k) * math.sin(math.min(1, t) * math.pi)
	end
end

local function at(self, where, up) self.spot.CFrame = CFrame.lookAlong(where, Vector3.xAxis, up or Vector3.yAxis) end
--- `hit` 0..1 from how hard the ground was met.
function Effects:land(s, hit)
	local c = ColorSequence.new(soil(s))
	self.ring.Color, self.cloud.Color = c, c
	at(self, Units.at(s.x, s.y + 0.05, s.z), Vector3.new(s.nx, s.ny, s.nz))
	self.ring:Emit(math.floor(4 + hit * 26))
	self.cloud:Emit(math.floor(1 + hit * 7))
end
function Effects:boost(s) self.gust = 1; at(self, Units.at(s.x, s.y + 0.1, s.z)); self.ring.Color = ColorSequence.new(Color3.fromRGB(255, 214, 80)); self.ring:Emit(16) end
function Effects:coin(where) at(self, where); self.star:Emit(4) end
function Effects:bounce(s) at(self, Units.at(s.x, s.y + 0.2, s.z)); self.star:Emit(9) end
function Effects:splashAt(where) at(self, where); self.splash:Emit(46) end
function Effects:confetti(s)
	at(self, Units.at(s.x, s.y + 0.5, s.z))
	for _, c in Units.tints do self.party.Color = ColorSequence.new(c); self.party:Emit(16) end
end
return Effects
