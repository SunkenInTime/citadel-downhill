-- The egg run's own effects: broken shell, warmth coming off an egg, fire, and a very small sneeze.
local Units = require(game:GetService("ReplicatedStorage").Park.Units)
local S = Units.studs
local Sparks = {}
Sparks.__index = Sparks
local FLECK, SHINE, FIRE = "rbxasset://textures/particles/SquareParticle.png", "rbxasset://textures/particles/sparkles_main.dds", "rbxasset://textures/particles/fire_main.dds"
local span = NumberRange.new
local function fade(a, b) return NumberSequence.new({ NumberSequenceKeypoint.new(0, a), NumberSequenceKeypoint.new(1, b) }) end
function Sparks.new()
	local self = setmetatable({ owe = 0 }, Sparks)
	local function source(props)
		local at = Instance.new("Attachment")
		at.Parent = workspace.Terrain
		local e = Instance.new("ParticleEmitter")
		e.Enabled, e.Rotation, e.RotSpeed = false, span(0, 360), span(-300, 300)
		for k, v in props do e[k] = v end
		e.Parent = at
		return { at = at, e = e }
	end
	self.chips = source({ Texture = FLECK, Size = fade(0.7, 0.25), Lifetime = span(0.5, 1), Speed = span(14, 34), SpreadAngle = Vector2.new(70, 70), Acceleration = Vector3.new(0, -80, 0), EmissionDirection = Enum.NormalId.Top })
	self.embers = source({ Texture = SHINE, Size = fade(0.5, 0), Lifetime = span(0.4, 0.8), Speed = span(1, 4), SpreadAngle = Vector2.new(60, 60), Acceleration = Vector3.new(0, 7, 0), LightEmission = 0.8, LightInfluence = 0, EmissionDirection = Enum.NormalId.Top })
	self.fire = source({ Texture = FIRE, Size = fade(3.4, 0.6), Lifetime = span(0.35, 0.8), Speed = span(8, 20), SpreadAngle = Vector2.new(120, 120), Color = ColorSequence.new(Color3.fromRGB(255, 226, 120), Color3.fromRGB(255, 84, 24)), LightEmission = 0.9, LightInfluence = 0, EmissionDirection = Enum.NormalId.Top })
	self.puff = source({ Texture = FIRE, Size = fade(0.9, 0.1), Lifetime = span(0.25, 0.45), Speed = span(9, 15), SpreadAngle = Vector2.new(16, 16), LightEmission = 0.9, LightInfluence = 0, EmissionDirection = Enum.NormalId.Front })
	return self
end
function Sparks:shell(p, color, n) self.chips.at.WorldPosition = p; self.chips.e.Color = ColorSequence.new(color); self.chips.e:Emit(n) end
--- A warm egg gives off embers, a hot one streams them.
function Sparks:warmth(p, notches, color, dt, touch)
	if notches < 3 then return end
	self.owe += dt * (notches - 2) * (if touch then 0.9 else 1.7)
	self.embers.at.WorldPosition = p
	if self.owe >= 1 then self.owe -= 1; self.embers.e.Color = ColorSequence.new(color); self.embers.e:Emit(1) end
end
function Sparks:burn(p) self.fire.at.WorldPosition = p; self.fire.e:Emit(26) end
function Sparks:sneeze(p, color) self.puff.at.WorldPosition = p; self.puff.e.Color = ColorSequence.new(color); self.puff.e:Emit(9) end
return Sparks
