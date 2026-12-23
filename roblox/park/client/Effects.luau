-- Dust, snow, splashes, sparks, speed. Square flecks, to match a world made of flat planes.
local Units = require(game:GetService("ReplicatedStorage").Park.Units)
local S = Units.studs
local Effects = {}
Effects.__index = Effects
local FLECK, PUFF, SHINE = "rbxasset://textures/particles/SquareParticle.png", "rbxasset://textures/particles/smoke_main.dds", "rbxasset://textures/particles/sparkles_main.dds"
local num = NumberSequence.new
local function fade(a, b) return NumberSequence.new({ NumberSequenceKeypoint.new(0, a), NumberSequenceKeypoint.new(1, b) }) end

function Effects.new()
	local p = Instance.new("Part")
	p.Name, p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.Transparency, p.Size = "Effects", true, false, false, false, 1, Vector3.one * 0.2
	p.Parent = workspace
	local self = setmetatable({ part = p, gain = 0 }, Effects)
	local function emitter(props)
		local e = Instance.new("ParticleEmitter")
		e.Enabled, e.LightInfluence, e.Rotation, e.RotSpeed = false, 1, NumberRange.new(0, 360), NumberRange.new(-260, 260)
		for k, v in props do e[k] = v end
		e.Parent = p
		return e
	end
	self.dirt = emitter({ Texture = FLECK, Size = fade(0.55, 0.1), Lifetime = NumberRange.new(0.3, 0.65), Speed = NumberRange.new(8, 20), SpreadAngle = Vector2.new(28, 28), Acceleration = Vector3.new(0, -70, 0), EmissionDirection = Enum.NormalId.Top })
	self.dust = emitter({ Texture = PUFF, Size = fade(1.2, 4.6), Transparency = fade(0.62, 1), Lifetime = NumberRange.new(0.5, 0.9), Speed = NumberRange.new(2, 6), SpreadAngle = Vector2.new(40, 40), Acceleration = Vector3.new(0, 5, 0), EmissionDirection = Enum.NormalId.Top })
	self.spark = emitter({ Texture = FLECK, Color = ColorSequence.new(Color3.fromRGB(255, 236, 150), Color3.fromRGB(255, 120, 40)), LightEmission = 1, LightInfluence = 0, Size = fade(0.4, 0), Lifetime = NumberRange.new(0.2, 0.45), Speed = NumberRange.new(18, 34), SpreadAngle = Vector2.new(35, 35), Acceleration = Vector3.new(0, -60, 0), EmissionDirection = Enum.NormalId.Back })
	self.star = emitter({ Texture = SHINE, Color = ColorSequence.new(Color3.fromRGB(255, 220, 90)), LightEmission = 1, LightInfluence = 0, Size = fade(1.6, 0), Lifetime = NumberRange.new(0.3, 0.6), Speed = NumberRange.new(10, 22), SpreadAngle = Vector2.new(180, 180) })
	self.party = emitter({ Texture = FLECK, LightInfluence = 0.3, Size = fade(0.9, 0.5), Lifetime = NumberRange.new(1.2, 2.4), Speed = NumberRange.new(40, 85), SpreadAngle = Vector2.new(50, 50), Acceleration = Vector3.new(0, -46, 0), Drag = 1.6 })
	self.splash = emitter({ Texture = FLECK, Color = ColorSequence.new(Color3.fromRGB(230, 250, 255), Color3.fromRGB(110, 205, 240)), Size = fade(1.5, 0.3), Lifetime = NumberRange.new(0.5, 1), Speed = NumberRange.new(24, 52), SpreadAngle = Vector2.new(35, 35), Acceleration = Vector3.new(0, -90, 0), EmissionDirection = Enum.NormalId.Top })
	-- A ribbon off the back wheel once a chain is going.
	local a, b = Instance.new("Attachment"), Instance.new("Attachment")
	a.Position, b.Position, a.Parent, b.Parent = Vector3.new(0, 0.5, 0), Vector3.new(0, 1.9, 0), p, p
	local t = Instance.new("Trail")
	t.Attachment0, t.Attachment1, t.Lifetime, t.LightEmission, t.LightInfluence, t.FaceCamera, t.Enabled = a, b, 0.45, 0.6, 0, true, false
	t.Transparency, t.WidthScale, t.Parent = fade(0.25, 1), fade(1, 0.2), p
	self.ribbon = t
	return self
end
--- What the ground throws up: the trail's own colour wherever the wheels are.
local function soil(s)
	if s.y > 152 then return Color3.fromRGB(238, 245, 255) end
	if s.z < -940 then return Color3.fromRGB(255, 226, 170) end
	if s.z < -615 and s.z > -835 then return Color3.fromRGB(226, 206, 172) end
	return Color3.fromRGB(226, 150, 100)
end
function Effects:update(s, dt, chain)
	local h = s.heading
	self.part.CFrame = CFrame.new(Units.at(s.x + math.sin(h) * 0.56, s.y + 0.06, s.z + math.cos(h) * 0.56)) * CFrame.Angles(0, h, 0)
	local hard = if s.mode == "ground" then math.clamp((s.speed - 9) / 26, 0, 1) * 0.35 + math.min(1, math.abs(s.driftAngle or 0) * 2.4) + (if s.boostT > 0 then 0.4 else 0) else 0
	self.gain += hard * dt * 46
	if self.gain >= 1 then
		local n, c = math.floor(self.gain), ColorSequence.new(soil(s))
		self.gain -= n
		self.dirt.Color, self.dust.Color = c, c
		self.dirt:Emit(n)
		if math.random() < 0.55 then self.dust:Emit(1) end
	end
	if s.mode == "grind" then self.spark:Emit(if math.random() < dt * 90 then 2 else 0) end
	self.ribbon.Enabled = chain >= 2
	if chain >= 2 then self.ribbon.Color = ColorSequence.new(Color3.fromHSV((0.12 + chain * 0.07) % 1, 0.75, 1)) end
end
function Effects:land(s, hit)
	local c = ColorSequence.new(soil(s))
	self.dirt.Color, self.dust.Color = c, c
	self.dirt:Emit(math.floor(6 + hit * 22))
	self.dust:Emit(math.floor(2 + hit * 8))
end
local function away(self, e, n, at)
	local was = self.part.CFrame
	self.part.CFrame = CFrame.new(at)
	e:Emit(n)
	self.part.CFrame = was
end
function Effects:coin(at) away(self, self.star, 9, at) end
function Effects:bounce() self.star:Emit(16) end
function Effects:splashAt(at) away(self, self.splash, 46, at) end
function Effects:confetti()
	for _, c in Units.tints do self.party.Color = ColorSequence.new(c); self.party:Emit(16) end
end
return Effects
