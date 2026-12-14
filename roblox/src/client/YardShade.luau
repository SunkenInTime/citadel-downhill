--!native
--!optimize 2
-- Studio may drop the sun cascades while loading a course. Bake the fixed
-- whitebox geometry into the grid once, using the actual edited layout.
-- Store only touched 8 m squares. A gutter lets adjacent squares share a
-- continuous filtered edge even when they occupy different atlas pages.
local Field = require(script.Parent.Field)
local Mesh = require(script.Parent.Mesh)
local Units = require(script.Parent.Units)
local fill = require(script.Parent.ShadowRaster).fill
local sun = Vector3.new(unpack(require(game.ReplicatedStorage.Engine.config.look).SUN_DIR)).Unit
local ray = sun / sun.Y
local side, density, pad = 8, 10, 5
local width = side * density + pad * 2
local perRow = 10
local YardShade = {}

function YardShade.project(hf, x, y, z)
	local initial = y - Field.height(hf, hf.h.data, x, z)
	local t = math.max(0, initial)
	for _ = 1, 3 do
		local depth = y - Field.height(hf, hf.h.data, x - t * ray.X, z - t * ray.Z)
		if math.abs(t - depth) < 0.005 then
			break
		end
		t = math.max(0, depth)
	end
	return vector.create(x - t * ray.X, z - t * ray.Z, initial)
end

local function project(hf, v)
	return YardShade.project(hf, v[1], v[2], v[3])
end

-- All faces share one coverage mask. Duplicate faces, butt joints and
-- overlapping rails therefore get exactly one layer of shade.
local function add(tiles, a, b, c)
	local hi = vector.max(a, vector.max(b, c))
	if hi.Z < 0.09 then
		return
	end
	local lo = vector.min(a, vector.min(b, c))
	local margin = pad / density
	for z = math.floor((lo.Y - margin) / side), math.floor((hi.Y + margin) / side) do
		for x = math.floor((lo.X - margin) / side), math.floor((hi.X + margin) / side) do
			local key = x * 1048576 + z
			local tile = tiles[key]
			if not tile then
				tile = { x = x * side, z = z * side, ink = buffer.create(width * width) }
				tiles[key] = tile
			end
			local shift = vector.create(pad - 0.5 - tile.x * density, pad - 0.5 - tile.z * density, 0)
			fill(tile.ink, a * density + shift, b * density + shift, c * density + shift, width, width, 0)
		end
	end
end

function YardShade.bake(course, statics)
	local tiles, strips = {}, {}
	-- The last group contains only the flat lane markings.
	for i = 1, #statics - 1 do
		for _, face in statics[i].faces do
			local a, b = project(course.hf, face[2]), project(course.hf, face[3])
			local c, d = project(course.hf, face[4]), project(course.hf, face[5])
			add(tiles, a, b, c)
			add(tiles, a, c, d)
		end
	end
	for _, t in tiles do
		local row = math.floor(t.z / 100) * 100 + 50
		strips[row] = strips[row] or {}
		table.insert(strips[row], t)
	end
	return strips
end

local function filter(ink, rgba, col, row, pitch)
	-- Separable [1 2 1] tent, about a tenth of a metre in the yard.
	local tmp = buffer.create(width * width * 2)
	for i = 1, width * width - 2 do
		buffer.writeu16(tmp, i * 2, buffer.readu8(ink, i - 1) + buffer.readu8(ink, i) * 2 + buffer.readu8(ink, i + 1))
	end
	for y = 1, width - 2 do
		local start = (row + y) * pitch + col
		for x = 1, width - 2 do
			local i = (y * width + x) * 2
			local a = buffer.readu16(tmp, i - width * 2)
				+ 2 * buffer.readu16(tmp, i)
				+ buffer.readu16(tmp, i + width * 2)
			buffer.writeu32(rgba, (start + x) * 4, 0x962d10 + math.floor(a / 16) * 16777216)
		end
	end
end

local function patch(m, hf, origin, tile, coords, cols, rows)
	local verts, uv = {}, {}
	local function face(a, b, c)
		m:SetFaceUVs(m:AddTriangle(verts[a], verts[b], verts[c]), { uv[a], uv[b], uv[c] })
	end
	for j = 0, side do
		for i = 0, side do
			local n = #verts + 1
			local x, z = tile.x + i, tile.z + side - j
			local y = Field.height(hf, hf.h.data, x, z)
			verts[n] = m:AddVertex(Vector3.new(x, y + 0.048, z) - origin)
			uv[n] = m:AddUV(
				Vector2.new((coords.X + pad + i * density) / cols, (coords.Y + pad + (side - j) * density) / rows)
			)
			if i > 0 and j > 0 then
				face(n - side - 2, n - side - 1, n)
				face(n - side - 2, n, n - 1)
			end
		end
	end
end

function YardShade.load(whitebox, z)
	local hf = whitebox.course.hf
	local list = {}
	for center, tiles in whitebox.shades do
		if math.abs(center - z) <= 255 then
			table.move(tiles, 1, #tiles, #list + 1, list)
			whitebox.shades[center] = nil
		end
	end
	local origin = Vector3.new(0, Field.height(hf, hf.h.data, 0, z), z)
	local capacity = perRow * perRow
	for first = 1, #list, capacity do
		local count = math.min(capacity, #list + 1 - first)
		local cols, rows = math.min(count, perRow) * width, math.ceil(count / perRow) * width
		local pixels = buffer.create(cols * rows * 4)
		local mesh = Mesh.editable()
		local started = os.clock()
		for i = 0, count - 1 do
			local tile = list[first + i]
			local x, y = i % perRow * width, (i // perRow) * width
			filter(tile.ink, pixels, x, y, cols)
			patch(mesh, hf, origin, tile, Vector2.new(x, y), cols, rows)
			if os.clock() - started > 0.004 then
				task.wait()
				started = os.clock()
			end
		end
		local part = Mesh.part(mesh, "Practice shadows", true)
		local image = Mesh.image("Practice shadows", Vector2.new(cols, rows))
		image:WritePixelsBuffer(Vector2.zero, image.Size, pixels)
		part.TextureContent = Mesh.freeze(image)
		part.Material = Enum.Material.Plastic
		part.CFrame = CFrame.new(origin * Units.studs)
		part.Transparency = 0.76
		if whitebox.parent.Parent then
			part.Parent = whitebox.parent
		else
			part:Destroy()
		end
	end
end

return YardShade
