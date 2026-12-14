--!optimize 2
-- Use the same skin as the open blades: relief, ground contact and the
-- distance fade are identical on both sides of each patch boundary.
local Mesh = require(script.Parent.Mesh)
local meadow = require(game:GetService("ReplicatedStorage").Engine.config.look).MEADOW
local Canopy = {}
function Canopy.texture() return Mesh.texture("Canopy", Vector2.new(1024, 1024)) end

local function swatch(mesh, slot)
	local y = 256 * slot + 128
	local function uv(dx, dy) return mesh:AddUV(Vector2.new((960 + dx) / 1024, (y + dy) / 1024)) end
	local id = uv(0, 0)
	if slot % 2 == 0 then
		return { id, id, id }
	end
	local a, b, c, d = uv(-58, -58), uv(58, -58), uv(-58, 58), uv(58, 58)
	return { { a, b, c }, { c, b, d } }
end

-- The foreground shell cutaways repeat every 8 by 4 metres. A second,
-- coarser lattice carries the stand out to the end of the grass field.
function Canopy.add(mesh, size, cells, distant, root, point, tri)
	local step = size / cells
	local width = cells + 1
	local layers = if distant then 4 else meadow.shellLayers
	local verts, colors, sample = {}, {}, {}
	local low = Color3.fromHex(if distant then "8BA847" else "658731")
	local high = Color3.fromHex(if distant then "C7D070" else "B9D660")
	local n = 0
	for k = 0, layers - 1 do
		local f = k / (layers - 1)
		local slot = math.round(f * (meadow.shellLayers - 1))
		local ox, oy = 448 * (slot % 2) + 32, 256 * (slot // 2) + 16
		local height = meadow.shellH[1] + (meadow.shellH[2] - meadow.shellH[1]) * f
		local hue = low:Lerp(high, math.sqrt(f))
		local opacity = if distant then 0.19 else 0.46
		local shade = {}
		for j = 1, 9 do
			local value = 0.76 + j * 0.033
			shade[j] = mesh:AddColor(Color3.new(hue.R * value, hue.G * value, hue.B * value), opacity)
		end
		for j = 0, 2 do
			for i = 0, 4 do
				sample[j * 5 + i + 1] = mesh:AddUV(Vector2.new((ox + 96 * i) / 1024, (oy + 112 * j) / 1024))
			end
		end
		for j = 0, cells do
			local z = j * step - 0.5 * size
			for i = 0, cells do
				local x = i * step - 0.5 * size
				local tuft = math.noise(x * 0.45, z * 0.53, 1.82)
				if i == 0 or j == 0 or i == cells or j == cells then
					tuft = 0
				end
				root(x, z)
				n += 1
				verts[n] = point(Vector3.new(x, height * (1 + 0.31 * tuft), z))
				colors[n] = shade[math.clamp(math.round(5 + tuft * 9), 1, 9)]
				if i > 0 and j > 0 then
					local a, b, c = n - width - 1, n - width, n - 1
					local p = ((j - 1) % 2) * 5 + (i - 1) % 4 + 1
					tri(
						verts[a],
						verts[c],
						verts[b],
						colors[a],
						colors[c],
						colors[b],
						{ sample[p], sample[p + 5], sample[p + 1] }
					)
					tri(
						verts[b],
						verts[c],
						verts[n],
						colors[b],
						colors[c],
						colors[n],
						{ sample[p + 1], sample[p + 5], sample[p + 6] }
					)
				end
			end
		end
	end
	return swatch(mesh, if distant then 2 else 0), swatch(mesh, if distant then 3 else 1)
end

return Canopy
