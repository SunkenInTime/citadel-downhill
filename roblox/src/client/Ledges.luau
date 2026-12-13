local Units = require(script.Parent.Units)
local E = game.ReplicatedStorage.Engine
local rock = require(E.world.geology)
local random = require(E.core.rng)
local js = require(E.Compat)
local Mesh = require(script.Parent.Mesh)
local Data = require(script.Parent.Data)
local Ledges = {}
local falls

local function color(n) return Color3.fromRGB(bit32.rshift(n, 16), bit32.extract(n, 8, 8), bit32.band(n, 255)) end
local function smooth(a, b, x)
	local v = math.clamp((x - a) / (b - a), 0, 1)
	return v * v * (3 - 2 * v)
end

-- The first half of the map is a moving curtain of foam, the second is
-- stationary spray. The UV height of the source mesh measures flight time
-- along a parabolic arc, so a streak accelerates continuously as it falls.
local function waterSurface(data)
	local water, foam = color(data.water), color(data.foam)
	local image = assert(game:GetService("AssetService"):CreateEditableImage({ Size = Vector2.new(512, 256) }))
	local pixels = buffer.create(512 * 256 * 4)
	for j = 0, 255 do
		local t = j / 256 * math.pi * 2
		local x, y = math.cos(t), math.sin(t)
		for i = 0, 511 do
			local u = (i % 256) / 128 - 1
			local veil = 0.5 + math.noise(u * 5, 1.11 * x, 1.11 * y)
			local streak = 0.5 + math.noise(u * 26, 2.47 * x, 2.47 * y)
			local white = smooth(0.31, 0.76, veil * 0.59 + streak * 0.58)
			local shade = water:Lerp(foam, white):Lerp(Color3.new(1, 1, 1), white * white * 0.58)
			local alpha = (1 - smooth(0.58, 1, math.abs(u))) * (white * 0.66 + 0.33)
			if i >= 256 then
				local r = math.sqrt(u * u + (j / 128 - 1) ^ 2) + (veil - 0.5) * 0.3
				alpha = (1 - smooth(0.02, 0.85, r)) * (white * 0.15 + 0.25)
			end
			buffer.writeu32(
				pixels,
				(j * 512 + i) * 4,
				math.round(shade.R * 255)
					+ 256 * math.round(shade.G * 255)
					+ 65536 * math.round(shade.B * 255)
					+ 16777216 * math.round(255 * alpha)
			)
		end
	end
	image:WritePixelsBuffer(Vector2.zero, image.Size, pixels)
	return Mesh.freeze(image)
end

local function waterfall()
	if falls then return falls end
	local data = game:GetService("HttpService"):JSONDecode(buffer.tostring(Data.read("Waterfall")))
	local surface = waterSurface(data)
	local m, ids, uv, shades, flow = Mesh.editable(), {}, {}, {}, {}
	for k = 1, #data.xyz, 3 do
		local i = #ids + 1
		local x, y, z = data.xyz[k], data.xyz[k + 1], data.xyz[k + 2]
		ids[i] = m:AddVertex(Vector3.new(x, y, z))
		local u, v = data.uv[2 * i - 1], data.uv[2 * i]
		local mist = v >= 1.5
		local a, b = if mist then 0.75 else 0.25, if mist then (v - 2) / 2 else v + z * 0.025
		local coord = Vector2.new(a + u * 0.245, b)
		uv[i] = m:AddUV(coord)
		if not mist then flow[i] = { id = uv[i], origin = coord } end
		shades[i] = m:AddColor(Color3.new(1, 1, 1), if mist then 1 else 1 - smooth(0.69, 1, v))
	end
	for i = 1, #data.index, 3 do
		local a, b, c = data.index[i] + 1, data.index[i + 1] + 1, data.index[i + 2] + 1
		local f = m:AddTriangle(ids[a], ids[b], ids[c])
		m:SetFaceUVs(f, { uv[a], uv[b], uv[c] })
		m:SetFaceColors(f, { shades[a], shades[b], shades[c] })
	end
	local part, packed = Mesh.animated(m, "Bridal falls")
	part.TextureContent, part.Transparency = surface, 0.015
	falls = { template = part, mesh = packed, flow = flow, last = -math.huge }
	return falls
end

function Ledges.flow(t)
	if not falls or math.abs(t - falls.last) < 1 / 25 then return end
	falls.last = t
	local offset = Vector2.new(0, t * 0.174 % 1)
	for _, v in falls.flow do
		falls.mesh:SetUV(v.id, v.origin - offset)
	end
end

-- Match HangingValley.sync for both a saved route and a streamed Endless
-- course. A neighbouring formation never depends on the order of loading.
function Ledges.place(parent, course, p)
	if p.asset ~= "cliffA" and p.asset ~= "cliffB" then return end
	local seed = if course.spine then course.spine.recipe.seed else course.seed
	local k = rock:cliffCell(p.z)
	local f = rock:formation(seed, k)
	local rand = random:mulberry32(bit32.bxor(js.imul(k, 374761393), seed))
	local spring = rock:springAt(seed, k)
	if not spring and rand() > 0.18 + f.wet * 0.65 then return end
	local top = p.sy * (if p.asset == "cliffA" then 260 else 280)
	local height = math.min(224, top * (if spring then 0.5 + rand() * 0.13 else 0.26 + rand() * 0.31))
	local span = if spring then 0.88 + f.wet * 0.69 + rand() * 0.35 else 0.4 + rand() * 0.8
	local transform = CFrame.new(p.x, p.y, p.z) * CFrame.Angles(0, p.rotY, 0)
	local function shelf(y, z, width, wet)
		local x = if wet then -13 else -3 - rand() * 9
		local name = "shelf" .. (math.floor(rand() * 4) + 1)
		local cf = transform * CFrame.new(x, y, z)
		Mesh.place(name, parent, cf, Vector3.new(1, 0.54 + rand() * 0.64, width))
		if wet then
			local water = waterfall()
			local fall = water.template:Clone()
			fall.CFrame = Units.frame(cf)
			fall.Size = water.template.Size * Vector3.new(
				0.8 + rand() * 0.36,
				y / 160,
				width * (0.54 + rand() * 0.62)
			)
			fall.Parent = parent
		end
	end
	local dz = (rand() - 0.5) * f.width * 0.48
	shelf(height, dz, span, spring)
	if height > 100 and rand() < f.rubble * 0.86 then
		local side = if dz < 0 then 1 else -1
		shelf(height * (0.44 + rand() * 0.28), dz + side * (17 + 12 * span), span * 0.54, spring and rand() < 0.63)
	end
end

return Ledges
