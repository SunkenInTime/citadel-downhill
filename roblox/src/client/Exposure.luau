--!optimize 2
-- A velocity pass isn't available to a Roblox experience. The grass rig
-- samples the start and end of the shutter. Two small shared textures
-- integrate light along that stroke, even when thousands of heads move.
local assets = game:GetService("AssetService")
local Exposure = {}
local STEPS = 20
local current = 0
local petals, grass

-- Cache the 21 exposures once. In steady flight neither image needs
-- an upload and there is no per-blade or per-petal work on the CPU.
local function create(size, sample)
	local image = assets:CreateEditableImage({ Size = Vector2.new(size, size) })
	if not image then return nil end
	local pixels = {}
	for step = 0, STEPS do
		pixels[step] = buffer.create(4 * size * size)
	end
	for y = 0, size - 1 do
		for x = 0, size - 1 do
			sample(pixels, (y * size + x) * 4, x, y)
		end
	end
	image:WritePixelsBuffer(Vector2.zero, image.Size, pixels[current])
	-- TextureContent bypasses MeshPart.Color. SurfaceAppearance lets each
	-- patch keep its own moving cloud, wall and aqueduct shadows.
	local skin = assets:CreateSurfaceAppearanceAsync({ ColorMap = Content.fromObject(image) })
	return { image = image, pixels = pixels, skin = skin }
end

function Exposure.blades(mesh, columns, samples)
	if not grass then
		grass = create(8, function(pixels, offset, i, j)
			local v = math.clamp(i, 1, 5)
			local mean = Color3.fromHex("4a7535"):Lerp(Color3.fromHex("91a93c"), (v - 1) / 4)
			local column = columns[v]
			local l = math.clamp((j - 1) / 2, 0, 2)
			local a, b, c = mesh:GetColor(column[1]), mesh:GetColor(column[2]), mesh:GetColor(column[3])
			local pigment = if l > 1 then b:Lerp(c, l - 1) else a:Lerp(b, l)
			for step, px in pixels do
				local t = step / STEPS
				local color = pigment:Lerp(mean, 0.96 * t)
				buffer.writeu8(px, offset, math.round(color.R * 255))
				buffer.writeu8(px, offset + 1, math.round(color.G * 255))
				buffer.writeu8(px, offset + 2, math.round(color.B * 255))
				buffer.writeu8(px, offset + 3, math.round(255 * (1 - (0.81 - 0.025 * l) * t)))
			end
		end)
	end
	if not grass then return nil end
	for i, column in columns do
		for j, id in column do
			samples[id] = mesh:AddUV(Vector2.new((i + 0.5) / 8, (j * 2 - 0.5) / 8))
		end
	end
	grass.skin.AlphaMode = Enum.AlphaMode.Transparency
	return grass.skin
end

-- SurfaceAppearance uses its colour map in place of vertex paint.
-- Each of the four species has a 32px cell. The left strip carries
-- stem, disc and petals. A radial falloff to the right sweeps the same
-- pigment between the two shutter poses when the camera is moving.
function Exposure.flowers(mesh, colors)
	if not petals then
		local palette = {}
		for i, pair in colors do
			palette[i] = { mesh:GetColor(pair[1]), mesh:GetColor(pair[2]) }
		end
		local stem = Color3.fromHex("47732F")
		petals = create(64, function(pixels, offset, x, y)
			local swatch = palette[1 + x // 32 + 2 * (y // 32)]
			x, y = x % 32, y % 32
			local dx, dy = (x - 19.5) / 12, (y - 15.5) / 16
			local falloff = math.exp(-3.4 * (dx * dx + dy * dy))
				* math.clamp((1 - math.abs(dx)) * 8, 0, 1)
				* math.clamp((1 - math.abs(dy)) * 6, 0, 1)
			local c = if x < 8 and y < 10 then stem elseif x < 8 and y < 20 then swatch[2] else swatch[1]
			local rgb = math.round(c.R * 255) + math.round(c.G * 255) * 256 + math.round(c.B * 255) * 65536
			for step, px in pixels do
				local t = step / STEPS
				local alpha = if x < 8 then 1 - 0.975 * t else falloff * t * 0.42
				buffer.writeu32(px, offset, rgb + math.round(alpha * 255) * 0x1000000)
			end
		end)
	end
	if not petals then return nil end
	petals.skin.AlphaMode = Enum.AlphaMode.Transparency
	local lookup = {}
	for i, pair in colors do
		local function uv(u, v)
			return mesh:AddUV(Vector2.new(((i - 1) % 2 * 32 + u) / 64, ((i - 1) // 2 * 32 + v) / 64))
		end
		local function solid(v)
			local a = uv(4, v)
			return { a, a, a }
		end
		local a, b, c, d = uv(9, 1), uv(31, 1), uv(9, 31), uv(31, 31)
		lookup[pair[1]] =
			{ stem = solid(5), seed = solid(15), petal = solid(26), start = { a, b, c }, finish = { b, d, c } }
	end
	return petals.skin, lookup
end

local function refresh(layer)
	if layer then layer.image:WritePixelsBuffer(Vector2.zero, layer.image.Size, layer.pixels[current]) end
end

function Exposure.update(amount)
	local step = math.round(STEPS * amount)
	if step == current then return end
	current = step
	refresh(petals)
	refresh(grass)
end

return Exposure
