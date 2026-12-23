-- What the tyres throw up, and the sparkle on rewards. Square flecks, to match a world
-- made of flat planes. Everything about speed starts gently and saturates before it hides the road.
local Units = require(game:GetService("ReplicatedStorage").Park.Units)
local S = Units.studs
local Effects = {}
Effects.__index = Effects
local FLECK, PUFF, SHINE = "rbxasset://textures/particles/SquareParticle.png", "rbxasset://textures/particles/smoke_main.dds", "rbxasset://textures/particles/sparkles_main.dds"
local span = NumberRange.new
local function fade(a, b) return NumberSequence.new({ NumberSequenceKeypoint.new(0, a), NumberSequenceKeypoint.new(1, b) }) end
local function smooth(a, b, x) local t = math.clamp((x - a) / (b - a), 0, 1) return t * t * (3 - 2 * t) end

function Effects.new()
	local function anchor(name)
		local p = Instance.new("Part")
		p.Name, p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.CastShadow, p.Transparency, p.Size = name, true, false, false, false, false, 1, Vector3.one * 0.2
		p.Parent = workspace
		return p
	end
	-- One part rides at the back tyre, thrown the way the tyre throws; the other goes wherever something happened.
	local self = setmetatable({ tyre = anchor("Tyre"), spot = anchor("Spot"), flecks = 0, puffs = 0 }, Effects)
	local function emitter(part, props)
		local e = Instance.new("ParticleEmitter")
		e.Enabled, e.LightInfluence, e.Rotation, e.RotSpeed = false, 1, span(0, 360), span(-260, 260)
		for k, v in props do e[k] = v end
		e.Parent = part
		return e
	end
	local front = Enum.NormalId.Front
	self.dirt = emitter(self.tyre, { Texture = FLECK, Size = fade(0.14, 0.05), Lifetime = span(0.16, 0.34), Speed = span(9, 20), SpreadAngle = Vector2.new(13, 13), Acceleration = Vector3.new(0, -62, 0), EmissionDirection = front })
	self.dust = emitter(self.tyre, { Texture = PUFF, Size = fade(0.55, 1.7), Transparency = fade(0.82, 1), Lifetime = span(0.2, 0.42), Speed = span(3, 8), SpreadAngle = Vector2.new(18, 18), EmissionDirection = front })
	self.spark = emitter(self.tyre, { Texture = FLECK, Color = ColorSequence.new(Color3.fromRGB(255, 236, 150), Color3.fromRGB(255, 120, 40)), LightEmission = 1, LightInfluence = 0, Size = fade(0.3, 0), Lifetime = span(0.16, 0.36), Speed = span(16, 32), SpreadAngle = Vector2.new(24, 24), Acceleration = Vector3.new(0, -60, 0), EmissionDirection = front })
	self.star = emitter(self.spot, { Texture = SHINE, Color = ColorSequence.new(Color3.fromRGB(255, 220, 90)), LightEmission = 0.4, LightInfluence = 0, Size = fade(0.48, 0), Lifetime = span(0.15, 0.25), Speed = span(8, 16), SpreadAngle = Vector2.new(180, 180) })
	self.ring = emitter(self.spot, { Texture = FLECK, LightInfluence = 1, Size = fade(0.4, 0.1), Lifetime = span(0.22, 0.5), Speed = span(12, 26), SpreadAngle = Vector2.new(74, 74), Acceleration = Vector3.new(0, -70, 0), EmissionDirection = Enum.NormalId.Top })
	self.cloud = emitter(self.spot, { Texture = PUFF, Size = fade(1, 3.5), Transparency = fade(0.75, 1), Lifetime = span(0.3, 0.6), Speed = span(5, 12), SpreadAngle = Vector2.new(84, 84), Drag = 3, EmissionDirection = Enum.NormalId.Top })
	self.party = emitter(self.spot, { Texture = FLECK, LightInfluence = 0.3, Size = fade(0.9, 0.5), Lifetime = span(1.2, 2.4), Speed = span(40, 85), SpreadAngle = Vector2.new(50, 50), Acceleration = Vector3.new(0, -46, 0), Drag = 1.6, EmissionDirection = Enum.NormalId.Top })
	self.splash = emitter(self.spot, { Texture = FLECK, Color = ColorSequence.new(Color3.fromRGB(230, 250, 255), Color3.fromRGB(110, 205, 240)), Size = fade(1.5, 0.3), Lifetime = span(0.5, 1), Speed = span(24, 52), SpreadAngle = Vector2.new(35, 35), Acceleration = Vector3.new(0, -90, 0), EmissionDirection = Enum.NormalId.Top })
	-- A short, thin ribbon off the back tyre once a chain is going.
	local a, b = Instance.new("Attachment"), Instance.new("Attachment")
	a.Position, b.Position, a.Parent, b.Parent = Vector3.new(0, 0.25, 0), Vector3.new(0, 0.55, 0), self.tyre, self.tyre
	local t = Instance.new("Trail")
	t.Attachment0, t.Attachment1, t.Lifetime, t.LightEmission, t.LightInfluence, t.FaceCamera, t.Enabled = a, b, 0.08, 0.12, 0, true, false
	t.Transparency, t.WidthScale, t.Parent = fade(0.18, 1), fade(1, 0.2), self.tyre
	t.Color = ColorSequence.new(Color3.fromRGB(255, 222, 108), Color3.fromRGB(234, 128, 48))
	self.ribbon = t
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

--- `rear` is the drawn back wheel's axle in studs: what is thrown comes off what is seen.
function Effects:update(s, dt, chain, rear, touch)
	local h, slip = s.heading, s.driftAngle or 0
	local contact = (rear or Units.at(s.x, s.y + 0.36, s.z)) - Vector3.new(0, 0.33 * S, 0)
	local back = Vector3.new(math.sin(h), 0, math.cos(h))
	local slide = if s.mode == "ground" then smooth(0.12, 0.5, math.abs(slip)) else 0
	-- Rolling throws a narrow fan straight back; sliding throws it out of the side the tyre is going.
	local out = Vector3.new(-back.Z, 0, back.X) * math.sign(slip) * -1
	local throw = (back:Lerp(out, slide * 0.75) + Vector3.new(0, 0.55 - slide * 0.15, 0)).Unit
	self.tyre.CFrame = CFrame.lookAlong(contact, throw)
	if s.mode == "ground" and s.speed > 5 then
		local rate = smooth(10, 30, s.speed) * 5 + slide * 19 + (if s.braking then 7 else 0) + (if s.boostT > 0 then 6 else 0)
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
	if s.mode == "grind" and math.random() < dt * 24 then self.spark:Emit(1) end
	-- Length in metres tracks the chain, independent of bike speed.
	local active = chain >= 2 and s.speed > 6 and s.mode ~= "bail"
	if active and not self.ribbon.Enabled then self.ribbon:Clear() end
	self.ribbon.Enabled = active
	if active then self.ribbon.Lifetime = math.min(0.24, (0.55 + math.min(chain, 9) * 0.25) / s.speed) end
end

local function at(self, where, up) self.spot.CFrame = CFrame.lookAlong(where, Vector3.xAxis, up or Vector3.yAxis) end
--- `hit` 0..1 from how hard the ground was met.
function Effects:land(s, hit)
	local c = ColorSequence.new(soil(s))
	self.ring.Color, self.cloud.Color = c, c
	at(self, Units.at(s.x, s.y + 0.05, s.z), Vector3.new(s.nx, s.ny, s.nz))
	self.ring:Emit(math.floor(hit * 14))
	self.cloud:Emit(math.floor(1 + hit * 3))
end
function Effects:boost(s) at(self, Units.at(s.x, s.y + 0.1, s.z)); self.ring.Color = ColorSequence.new(Color3.fromRGB(255, 214, 80)); self.ring:Emit(7) end
function Effects:coin(where) at(self, where); self.star:Emit(1) end
function Effects:bounce(s) at(self, Units.at(s.x, s.y + 0.2, s.z)); self.star:Emit(5) end
function Effects:splashAt(where) at(self, where); self.splash:Emit(46) end
function Effects:confetti(s)
	at(self, Units.at(s.x, s.y + 0.5, s.z))
	for _, c in Units.tints do self.party.Color = ColorSequence.new(c); self.party:Emit(7) end
end
return Effects
