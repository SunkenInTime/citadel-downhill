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
	-- Each swatch spans a whole blade. The taper is in the geometry, so
	-- contract the horizontal UV range with it to soften both edges all
	-- the way up. A single UV per row leaves a hard cut along the sides.
	local stride = 12
	local width = stride * #columns
	if not grass then
		local palette = {}
		for i, column in columns do
			palette[i] = {
				mesh:GetColor(column[1]),
				mesh:GetColor(column[2]),
				mesh:GetColor(column[3]),
				Color3.fromHex("246340"):Lerp(Color3.fromHex("b4cd44"), (i - 1) / 4),
			}
		end
		grass = create(width, function(pixels, offset, i, j)
			local v = i // stride + 1
			local column = palette[v]
			local h = math.clamp(((j + 0.5) / width - 0.1) / 0.8, 0, 1)
			local w = if h < 0.5 then 1 - h * 0.54 else 1.46 * (1 - h)
			local x = math.abs((i % stride + 0.5) - 0.5 * stride) / math.max(0.9, w * 5)
			local pigment = if h > 0.5
				then column[2]:Lerp(column[3], h * 2 - 1)
				else column[1]:Lerp(column[2], h * 2)
			local falloff = math.clamp((1 - x) * 1.42, 0, 1)
			local soft = falloff * falloff * (3 - 2 * falloff)
			for step, px in pixels do
				local t = step / STEPS
				local color = pigment:Lerp(column[4], 0.52 * t)
				local edge = 1 - (1 - soft) * (0.35 + 0.65 * math.sqrt(t))
				local alpha = edge / (1 + 8.3 * t) * (1 - 0.17 * t) * (1 - t * math.abs(2 * h - 1) ^ 2 * 0.52)
				buffer.writeu8(px, offset, math.round(color.R * 255))
				buffer.writeu8(px, offset + 1, math.round(color.G * 255))
				buffer.writeu8(px, offset + 2, math.round(color.B * 255))
				buffer.writeu8(px, offset + 3, math.round(255 * alpha))
			end
		end)
	end
	if not grass then return nil end
	for i, column in columns do
		for j, id in column do
			local band = {}
			for side = -1, 1 do
				local x = stride * (i - 0.5) + side * (if j == 1 then 5 else 3.65)
				band[side] = mesh:AddUV(Vector2.new(x / width, 0.1 + 0.4 * (j - 1)))
			end
			samples[id] = band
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
				-- Preserve the opaque centre next to the tyres, where the two
				-- swept edges coincide. The outer track carries the soft light.
				local alpha = if x < 8 then 1 - 0.905 * t ^ 0.73 else falloff * math.sqrt(t) * 0.218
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
