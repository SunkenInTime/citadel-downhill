--!native
--!optimize 2
-- Distant hills show the tops of the grass. At riding distance the gaps
-- between blades expose their darker roots. Shade just that area live.
local Terrain = require(script.Parent.Terrain)
local Field = require(script.Parent.Field)
local Units = require(script.Parent.Units)
local Mesh = require(script.Parent.Mesh)
local Light = require(script.Parent.MeadowLight)
local grass = require(game:GetService("ReplicatedStorage").Engine.config.look).MEADOW
local Undergrowth = {}
Undergrowth.__index = Undergrowth
local radius = 10
local width = radius * 2 + 1
local function hex(c) return Color3.fromRGB(bit32.rshift(c, 16), bit32.extract(c, 8, 8), bit32.band(c, 255)) end
local low, high, tip = hex(grass.body[1]), hex(grass.body[2]), hex(grass.tip[2])
local shade = Color3.fromHex("1B4B43")
local groundLow, groundHigh = hex(grass.ground[1]), hex(grass.ground[2])

function Undergrowth.new(parent)
	local m, vertices, colors, uv, falloff = Mesh.editable(), {}, {}, {}, {}
	local function face(i, j, k)
		local f = m:AddTriangle(vertices[i], vertices[j], vertices[k])
		m:SetFaceColors(f, { colors[i], colors[j], colors[k] })
		m:SetFaceUVs(f, { uv[i], uv[j], uv[k] })
	end
	for z = radius, -radius, -1 do
		for x = -radius, radius do
			local i = #vertices + 1
			local alpha = math.clamp((radius - math.sqrt(x * x + z * z)) / (radius * 0.53), 0, 1)
			vertices[i] = m:AddVertex(Vector3.new(x, z * 0.1, z))
			colors[i] = m:AddColor(low, 1)
			uv[i] = m:AddUV(Vector2.new(x, z))
			falloff[i] = alpha * alpha * (3 - 2 * alpha)
			if x > -radius and z < radius then
				face(i - width - 1, i - width, i)
				face(i - width - 1, i, i - 1)
			end
		end
	end
	local part, mesh = Mesh.animated(m, "Undergrowth")
	part.TextureContent = Terrain.meadowTexture()
	part.Transparency = 1
	part.Parent = parent
	-- Coordinates that leave one side of the window supply slots to the
	-- opposite side. A one-metre move resamples a strip, not the full hill.
	local cache = table.create(width * width)
	for i = 1, width * width do
		cache[i] = {}
	end
	return setmetatable(
		{
			m = mesh,
			part = part,
			verts = vertices,
			colors = colors,
			uv = uv,
			falloff = falloff,
			cache = cache,
			x = math.huge,
			z = math.huge,
			nextLight = 0,
		},
		Undergrowth
	)
end

local function light(tile, x, z, t)
	local broad, crest = Light.tone(x, z, t)
	local k = (0.61 + 0.42 * Terrain.cloud(x, z, t)) * tile.slope
	local col = groundLow:Lerp(groundHigh, broad):Lerp(low:Lerp(high, broad), 0.55):Lerp(tip, crest * 0.026)
	tile.target = Color3.new(col.R * k * 1.14, col.G * k * 1.062, col.B * k * 0.965):Lerp(shade, tile.shade)
	tile.nextLight = t + 0.19
end

function Undergrowth:update(c, s, t, open)
	local hf = c.hf
	local x, z = math.round(s.x), math.round(s.z)
	local h = Field.height(hf, hf.h.data, x, z)
	local strength = open * open * math.clamp((7 - s.y + h) * 0.2, 0, 1)
	if strength < 0.01 then
		if self.visible then
			self.part.Transparency = 1
			self.visible = false
		end
		return
	end
	local moved = self.x ~= x or self.z ~= z
	if not moved and self.visible and t < self.nextLight and math.abs(strength - self.strength) < 0.035 then
		return
	end
	self.x, self.z, self.nextLight, self.strength = x, z, t + 0.11, strength
	local m, verts, colors = self.m, self.verts, self.colors
	local i = 0
	for dz = radius, -radius, -1 do
		local pz = z + dz
		local wall = c:wallX(pz)
		local row = (pz % width) * width + 1
		for dx = -radius, radius do
			i += 1
			local px = x + dx
			local tile = self.cache[row + px % width]
			local dirty = tile.x ~= px or tile.z ~= pz
			if dirty then
				tile.h, tile.color, tile.shade, tile.slope, tile.crop, tile.uv = Terrain.turf(hf, px, pz, wall)
				tile.x, tile.z = px, pz
			end
			if moved then
				m:SetPosition(verts[i], Vector3.new(dx, tile.h - h + 0.018, dz))
				m:SetUV(self.uv[i], tile.uv)
			end
			if dirty or t >= tile.nextLight or tile.nextLight > t + 0.19 then light(tile, px, pz, t) end
			local blend = self.falloff[i] * tile.crop * 0.944 * strength
			m:SetColor(colors[i], tile.color:Lerp(tile.target, blend))
		end
	end
	if moved then self.part.CFrame = CFrame.new(Vector3.new(x, h, z) * Units.studs) end
	if not self.visible then
		self.part.Transparency = 0
		self.visible = true
	end
end

return Undergrowth
