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
			local mean = Color3.fromHex("2F562D"):Lerp(Color3.fromHex("8FAA36"), (v - 1) / 4)
			local column = columns[v]
			local l = math.clamp((j - 1) / 2, 0, 2)
			local a, b, c = mesh:GetColor(column[1]), mesh:GetColor(column[2]), mesh:GetColor(column[3])
			local pigment = if l > 1 then b:Lerp(c, l - 1) else a:Lerp(b, l)
			for step, px in pixels do
				local color = pigment:Lerp(mean, 0.78 * step / STEPS)
				buffer.writeu8(px, offset, math.round(color.R * 255))
				buffer.writeu8(px, offset + 1, math.round(color.G * 255))
				buffer.writeu8(px, offset + 2, math.round(color.B * 255))
				buffer.writeu8(px, offset + 3, 255)
			end
		end)
	end
	if not grass then return nil end
	for i, column in columns do
		for j, id in column do
			samples[id] = mesh:AddUV(Vector2.new((i + 0.5) / 8, (j * 2 - 0.5) / 8))
		end
	end
	return grass.skin
end

function Exposure.flowers(mesh)
	if not petals then
		-- Left strip covers the real flower. Right three quarters hold the
		-- soft imprint of its petals moving past the lens.
		petals = create(64, function(pixels, offset, x, y)
			local dx, dy = (x - 39.5) / 24, (y - 31.5) / 32
			local falloff = math.exp(-3.4 * (dx * dx + dy * dy))
				* math.clamp((1 - math.abs(dx)) * 8, 0, 1)
				* math.clamp((1 - math.abs(dy)) * 6, 0, 1)
			for step, px in pixels do
				local t = step / STEPS
				local alpha = if x < 12 then 1 - 0.975 * t else falloff * t * 0.307
				buffer.writeu32(px, offset, 0xFFFFFF + math.round(alpha * 255) * 0x1000000)
			end
		end)
	end
	if not petals then return nil end
	petals.skin.AlphaMode = Enum.AlphaMode.Transparency
	local center = mesh:AddUV(Vector2.new(0.08, 0.5))
	local x, y = mesh:AddUV(Vector2.new(0.25, 0.01)), mesh:AddUV(Vector2.new(0.99, 0.01))
	local u, v = mesh:AddUV(Vector2.new(0.25, 0.99)), mesh:AddUV(Vector2.new(0.99, 0.99))
	return petals.skin, { center, center, center }, { x, y, u }, { y, v, u }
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
