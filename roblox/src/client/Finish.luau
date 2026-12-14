--!optimize 2
-- One material per source texture set. SurfaceAppearance needs live image
-- content in Studio. Keep the maps shared across chunks, riders and laps.
local assets = game:GetService("AssetService")
local Data = require(script.Parent.Data)
local Finish = {}
local swatches, templates, loading = {}, {}, {}

function Finish.swatch(value)
	local byte = math.round(value * 255)
	if swatches[byte] then
		return swatches[byte]
	end
	local image = assets:CreateEditableImage({ Size = Vector2.new(4, 4) })
	if not image then
		return nil
	end
	local color = Color3.fromRGB(byte, byte, byte)
	image:DrawRectangle(Vector2.zero, image.Size, color, 0, Enum.ImageCombineType.Overwrite)
	local content = Content.fromObject(image)
	swatches[byte] = content
	return content
end

local function create(style, base)
	local inputs = { RoughnessMap = Finish.swatch(style.roughness) }
	if not inputs.RoughnessMap then
		return nil
	end
	if style.metalness then
		inputs.MetalnessMap = Finish.swatch(style.metalness)
	end
	if style.transmission then
		inputs.EmissiveMask = Finish.swatch(1)
	end
	local allocated = {}
	local function map(key, spec)
		local image = assets:CreateEditableImage({ Size = Vector2.new(spec.size, spec.height or spec.size) })
		if not image then
			return false
		end
		table.insert(allocated, image)
		image:WritePixelsBuffer(Vector2.zero, image.Size, Data.read(spec.id))
		inputs[key] = Content.fromObject(image)
		return true
	end
	local pigment = base or style.overlay
	if
		(pigment and not map("ColorMap", pigment))
		or (style.normal and not map("NormalMap", style.normal))
		or (style.gloss and not map("RoughnessMap", style.gloss))
	then
		-- Lower memory clients still get the original colour bake. Don't
		-- retain an incomplete set or retry allocations on every new tile.
		for _, image in allocated do
			image:Destroy()
		end
		return nil
	end
	local skin = assets:CreateSurfaceAppearanceAsync(inputs)
	skin.Name = style.id
	if style.transmission then
		skin.EmissiveTint = style.transmission
		skin.EmissiveStrength = 0
	end
	return skin
end

function Finish.template(style, base)
	local key = style.id
	while loading[key] do
		task.wait()
	end
	if templates[key] ~= nil then
		return templates[key]
	end
	loading[key] = true
	local ok, result = pcall(create, style, base)
	loading[key] = nil
	if not ok then
		error(result)
	end
	templates[key] = result or false
	return templates[key]
end

return Finish
