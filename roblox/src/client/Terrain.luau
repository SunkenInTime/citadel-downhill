--!native
--!optimize 2
-- Resample the same triangular surface the wheels contact. The moving window
-- has one vertex per metre under the rider and progressively coarser distant tiles.
local Units = require(script.Parent.Units)
local Mesh = require(script.Parent.Mesh)
local Finish = require(script.Parent.Finish)
local Light = require(script.Parent.MeadowLight)
local Field = require(script.Parent.Field)
local fieldSample = Field.height
local Forest = require(script.Parent.Forest)
local Grid = require(script.Parent.TileGrid)
local Terrain = {}
Terrain.__index = Terrain
local tile = 64
local stands = require(script.Parent.Data).read("Stands")
local cs, sn = math.cos(0.41), math.sin(0.41)
local textures = {}
local foliage = {
	id = "Meadow grain",
	roughness = 0.946,
	overlay = { id = "SwardMatte", size = 1024 },
	normal = { id = "SwardNormal", size = 512 },
}
local paving = {
	id = "Causeway stone",
	roughness = 0.80,
	overlay = { id = "PavingMatte", size = 256 },
	normal = { id = "PavingNormal", size = 256 },
}
local look = require(game.ReplicatedStorage.Engine.config.look)
local function color(hex) return Color3.fromRGB(bit32.rshift(hex, 16), bit32.extract(hex, 8, 8), bit32.band(hex, 255)) end
local gray, gold, warm = Color3.fromHex("44497D"), Color3.fromHex("DAB468"), color(look.MEADOW.pathStone)
local cool, hot = Color3.fromHex("284B24"), Color3.fromHex("DAE75D")
local dark, teal = Color3.fromHex("10332F"), Color3.fromHex("29635A")
local blue = color(look.CITADEL.shadowCore):Lerp(Color3.fromHex("A7B8EF"), 0.6)
local stoneHalf = blue:Lerp(color(look.CITADEL.limestoneHalf), 0.4)
local yardSlopeC, yardShadowC = Color3.fromHex("D4E5FF"), Color3.fromHex("80A0CB")

local coolR, coolG, coolB = cool.R, cool.G, cool.B
local hotR, hotG, hotB = hot.R, hot.G, hot.B
local goldR, goldG, goldB = gold.R, gold.G, gold.B
local warmR, warmG, warmB = warm.R, warm.G, warm.B
local darkR, darkG, darkB = dark.R, dark.G, dark.B
local tealR, tealG, tealB = teal.R, teal.G, teal.B
local grayR, grayG, grayB = gray.R, gray.G, gray.B
local blueR, blueG, blueB = blue.R, blue.G, blue.B
local ysR, ysG, ysB = yardSlopeC.R, yardSlopeC.G, yardSlopeC.B
local yshR, yshG, yshB = yardShadowC.R, yardShadowC.G, yardShadowC.B

local function clamp(x) return math.clamp(x, 0, 1) end

local function texture(kind)
	if textures[kind] then
		return textures[kind]
	end
	local grid = kind == "Grid"
	local n = if grid then 500 else 1024
	if not grid then
		textures[kind] = Mesh.texture("Sward", Vector2.new(n, n))
		return textures[kind]
	end
	local image = assert(game:GetService("AssetService"):CreateEditableImage({ Size = Vector2.new(n, n) }))
	local pixels = buffer.create(n * n * 4)
	for z = 0, n - 1 do
		for x = 0, n - 1 do
			local major = x == 0 or z == 0 or x == n - 1 or z == n - 1
			local minor = x % 100 <= 1 or z % 100 <= 1
			buffer.writeu32(
				pixels,
				4 * (z * n + x),
				if major then 0xffc39a76 elseif minor then 0xffd8c0ab else 0xfffbf4f0
			)
		end
	end
	image:WritePixelsBuffer(Vector2.zero, image.Size, pixels)
	textures[kind] = Mesh.freeze(image)
	return textures[kind]
end

-- Light and pigment are sampled both at ground vertices and at the roots
-- of the grass. The web course already contains the baked sun occlusion.
local function smooth(low, high, value)
	local x = math.clamp((value - low) / (high - low), 0, 1)
	return x * x * (3 - 2 * x)
end

-- Same 96 m texture, rotation and cloud-shadow coordinates as tsl/wind.
function Terrain.stand(x, z)
	local px, pz = (cs * x - sn * z) / 96, (sn * x + cs * z) / 96
	local i = math.floor(pz % 1 * 512) * 512 + math.floor(px % 1 * 512)
	return buffer.readu8(stands, i) * (1 / 255), buffer.readu8(stands, 262144 + i) * (1 / 255)
end

function Terrain.cloud(x, z, t)
	local u, v = x + 1.08 * t, z + 2.9 * t
	-- Sample mip 1 at texel centres with wrapping, as in the web shader.
	-- A nearest-neighbour read produces rectangular shadows 5.6 m wide.
	local fx, fz = (u + v * 0.37) * (512 / 2850) - 0.5, v * (512 / 1600) - 0.5
	local a, b = math.floor(fx), math.floor(fz)
	local i, j = a % 512, (a + 1) % 512
	local k, l = 262144 + b % 512 * 512, 262144 + (b + 1) % 512 * 512
	local dx, dz = fx - a, fz - b
	local r0 = buffer.readu8(stands, k + i) * (1 - dx) + buffer.readu8(stands, k + j) * dx
	local r1 = buffer.readu8(stands, l + i) * (1 - dx) + buffer.readu8(stands, l + j) * dx
	return smooth(0.59, 0.79, (r0 + (r1 - r0) * dz) / 255)
end

local function surface(x, z, wall, facing, occlusion, cloud, cover)
	local spur = Light.spur(x, z, wall, cover)
	local shade = 1 - (1 - occlusion) * (1 - spur)
	local slope = 0.74 + 0.26 * smooth(0.17, 0.37, facing)
	local gain = slope + (1.1 - slope) * smooth(wall + 2, wall + 7, x)
	local dome, tall = Terrain.stand(x, z)
	local broad, crest = Light.tone(x, z, 0)
	-- The field shader's energy is linear. Vertex pigment is displayed
	-- through the engine's diffuse pass, so interpolate in display
	-- space only after applying the cloud and the surface angle.
	local light = math.sqrt((0.48 + 0.63 * cloud) * gain)
	local value = light * (0.586 + 0.22 * broad + 0.249 * crest) + (dome - 0.5) * 0.168 + (tall - 0.75) * 0.164
	return shade, math.clamp(value, 0, 1), gain
end

-- The render grid and source field both have integral metre vertices.
-- Fetch exact lattice points from the row-major buffer without bilinear
-- interpolation. The view outside the western boundary continues its grade.
local function sample(hf, hData, x, z)
	local nx = hf.nx
	local col = math.clamp(x - hf.x0, 0, nx - 2)
	local r = math.clamp(hf.z0 - z, hf.rowLo, hf.rowHi - 2)
	local row = r % hf.nz
	local k = (row * nx + col) * 4
	local nextK = if row + 1 == hf.nz then col * 4 else k + nx * 4
	local h = buffer.readf32(hData, k)
	local dx = buffer.readf32(hData, k + 4) - h
	local dz = h - buffer.readf32(hData, nextK)
	return h + math.min(0, x - hf.x0) * 0.035, dx, dz, k
end

-- Direct-buffer version of Heightfield:sample + ceilingAt (zero metatable __index).
function Terrain.light(field, x, z, wall)
	local nx, nz, cell = field.nx, field.nz, field.cell
	local fc = math.clamp((x - field.x0) / cell, 0, nx - 1.001)
	local fr = math.clamp((field.z0 - z) / cell, field.rowLo, field.rowHi - 1.001)
	local c = math.floor(fc)
	local r = math.floor(fr)
	local u, v = fc - c, fr - r
	local pr0 = (r % nz + nz) % nz
	local pr1 = ((r + 1) % nz + nz) % nz
	local c0 = if c < 0 then 0 elseif c >= nx then nx - 1 else c
	local c1 = if c + 1 < 0 then 0 elseif c + 1 >= nx then nx - 1 else c + 1
	local k00 = (pr0 * nx + c0) * 4
	local k10 = (pr0 * nx + c1) * 4
	local k01 = (pr1 * nx + c0) * 4
	local k11 = (pr1 * nx + c1) * 4
	local hData = field.h.data
	local h00 = buffer.readf32(hData, k00)
	local h10 = buffer.readf32(hData, k10)
	local h01 = buffer.readf32(hData, k01)
	local h11 = buffer.readf32(hData, k11)
	local du, dv
	if u >= v then
		du, dv = h10 - h00, h11 - h10
	else
		dv, du = h01 - h00, h11 - h01
	end
	local gx, gz = du / cell, -dv / cell
	local facing = (-gx * 0.79 + 0.47 - gz * 0.39) / math.sqrt(gx * gx + 1 + gz * gz)
	local ceilData = field.ceil.data
	local sun = field.sun
	local occlusion
	if sun then
		occlusion = Field.occlusion(field, x, z)
	else
		local a, b = buffer.readf32(ceilData, k00), buffer.readf32(ceilData, k10)
		local d, e = buffer.readf32(ceilData, k01), buffer.readf32(ceilData, k11)
		occlusion = smooth(0.13, 0.6, (a * (1 - u) + b * u) * (1 - v) + (d * (1 - u) + e * u) * v)
	end
	local cover = if x > wall + 8 then fieldSample(field, ceilData, wall - 0.6, z) else 0
	return surface(x, z, wall, facing, occlusion, Terrain.cloud(x, z, 0), cover)
end

local function groundColorRGB(ceilData, mapData, x, z, wall, dx, dz, offset, cover, sun, gain)
	local facing = (0.47 - dx * 0.79 - dz * 0.39) / math.sqrt(dx * dx + 1 + dz * dz)
	local occlusion = if sun then buffer.readu8(sun, offset / 4) * gain else smooth(0.13, 0.6, buffer.readf32(ceilData, offset))
	local shade, value, slope =
		surface(x, z, wall, facing, occlusion, Terrain.cloud(x, z, 0), cover)
	local crop = buffer.readu8(mapData, offset) * (1 / 255)
	local flowers = buffer.readu8(mapData, offset + 1) * (1 / 255)
	local lane = buffer.readu8(mapData, offset + 2) * (1 / 255)
	local stone = buffer.readu8(mapData, offset + 3) * (1 / 255)
	local grain = math.noise(x / 2.4, z / 2.2, 2.8)
	-- The right bank is already shaded by fieldLight. Its rising faces
	-- also turn away from the native sun. Recover that second loss of
	-- skylight before laying down the cool shadow of the wall.
	local lee = smooth(0.07, 0.42, dx) * smooth(wall - 65, wall - 19, x) * crop
	local k = math.clamp(value * 0.91 + grain * 0.175 + lane * 0.05 + flowers * 0.12 + lee * 0.43, 0, 1)
	local invCrop = 1 - crop
	local sr = coolR + (hotR + 0.133 * lee - coolR) * k
	local sg = coolG + (hotG + 0.091 * lee - coolG) * k
	local sb = coolB + (hotB - coolB) * k
	sr += (goldR - sr) * invCrop
	sg += (goldG - sg) * invCrop
	sb += (goldB - sb) * invCrop
	if stone > 0 then
		-- Terrain.ts shades the worn limestone with the same three
		-- bands as the Citadel. The stone does not take the grass dye.
		local half = smooth(-0.02, 0.06, facing)
		local sun = smooth(0.26, 0.34, facing)
		local r = blueR + (stoneHalf.R - blueR) * half
		local g = blueG + (stoneHalf.G - blueG) * half
		local b = blueB + (stoneHalf.B - blueB) * half
		sr += (r + (warmR - r) * sun - sr) * stone
		sg += (g + (warmG - g) * sun - sg) * stone
		sb += (b + (warmB - b) * sun - sb) * stone
	end

	local ur = darkR + (tealR - darkR) * k
	local ug = darkG + (tealG - darkG) * k
	local ub = darkB + (tealB - darkB) * k
	ur += (grayR - ur) * invCrop
	ug += (grayG - ug) * invCrop
	ub += (grayB - ub) * invCrop
	ur += (blueR - ur) * stone
	ug += (blueG - ug) * stone
	ub += (blueB - ub) * stone

	local contact = if x > wall - 10 then 1 - math.exp(-math.max(wall - x, 0) / 1.25) * smooth(4, 9, cover) * look.MEADOW.contactWall else 1
	return (sr + (ur - sr) * shade) * contact, (sg + (ug - sg) * shade) * contact, (sb + (ub - sb) * shade) * contact, shade, slope, crop, stone
end

-- These samples use the exact same diagonal, dye and UVs as the 64 m
-- ground tiles. The root layer can therefore fade back to the baked hill.
function Terrain.turf(hf, x, z, wall)
	local h, dx, dz, offset = sample(hf, hf.h.data, x, z)
	local cover = if x > wall - 10 then fieldSample(hf, hf.ceil.data, wall - 0.6, z) else 0
	local r, g, b, shade, slope, crop = groundColorRGB(hf.ceil.data, hf.map.data, x, z, wall, dx, dz, offset, cover, hf.sun, 0.25 / 255)
	return h, Color3.new(r, g, b), shade, slope, crop, Vector2.new((cs * x - sn * z) / 96, (sn * x + cs * z) / 96)
end

-- Share both maps across the fixed tiles and the moving layer under
-- the wheels. Clients with no room for a live map keep the frozen bake.
function Terrain.dress(part)
	local skin = Finish.template(foliage)
	if skin then
		skin:Clone().Parent = part
	else
		part.TextureContent = texture("Meadow")
	end
end

-- Past the playable ring, sample the same terrain profile the web
-- generator uses to close its last wall. Gradually widen row spacing as
-- the hills disappear into the blue of the mountains.
local beyond = { 16, 32, 48, 64, 80, 96, 128, 160, 192, 224, 256, 304, 368, 448, 576 }

local function skyline(profile, hf, x, z, wall, depth)
	local h = profile:height(math.max(hf.x0, x), z) + math.min(x - hf.x0, 0) * 0.035
	local _, value = surface(x, z, wall, 0.31, 0, Terrain.cloud(x, z, 0), 0)
	local tint = cool:Lerp(hot, value):Lerp(Color3.new(0.79, 0.78, 0.95), smooth(0, 576, depth) * 0.95)
	return h - 0.54, tint.R, tint.G, tint.B
end

-- The ground has already been frozen. Reuse its positions, closing
-- the skirts onto the surface, and keep the UVs on the packed grid.
-- Otherwise an extra 65 × 65 editor competes with the alpine textures.
local function stoneShadow(part, grid, positions, key, prior)
	local dim, border = Mesh.sunlight.side, Mesh.sunlight.border
	local count = grid.width * grid.rows
	local coords = grid.shadowUV
	if not coords then
		local extent = 1 - 2 * border / dim
		coords = table.create(#positions)
		for i = 1, count do
			local a = positions[i]
			coords[i] = Vector2.new(0.5 + a.X / tile * extent, 0.5 - a.Z / tile * extent)
		end
		grid.shadowUV = coords
		grid.white = table.create(#positions, Color3.new(1, 1, 1))
	end
	for _, edge in grid.skirt do
		for _, top in edge do
			count += 1
			positions[count], coords[count] = positions[top], coords[top]
		end
	end
	-- The resolution of the receiving hill changes during the ride.
	-- Only the geometry needs replacing. Retain the immutable light map.
	local texture = if prior then prior.TextureContent else Mesh.texture("Sun_" .. key, Vector2.new(dim, dim), true)
	local shade = Grid.part(grid, "Cast stone", positions, grid.white, coords)
	shade.TextureContent = texture
	shade.CFrame = part.CFrame + Vector3.yAxis * (0.106 * Units.studs)
	shade.Material = Enum.Material.Plastic
	shade.Transparency = 0.22
	-- CloudShade clones the ground to draw the moving sky. The
	-- architecture is stationary and must be applied only once.
	shade.Archivable = false
	shade.Parent = part
end

local function tilePart(self, tx, tz, stride, distant, ridge)
	local c, hf, yard = self.course, self.course.hf, self.yard
	local hData, ceilData, mapData = hf.h.data, hf.ceil.data, hf.map.data
	local span = if distant then 192 else tile
	local x0, z0 = tx * span, tz * span
	local count = span / stride
	-- Endless has one moving lip across the entire width of the valley.
	-- Overlap the last complete row, then carry its far edge into the haze.
	local endX = if ridge then 192 else x0 + span
	local centerX = (x0 + endX) * 0.5
	-- Even the coarse rings must keep the vertical step inside the wall.
	-- Otherwise an 8 m triangle covers the rampart and its hanging flags.
	local columns = {}
	local wallMid = c:wallX(z0 + span / 2)
	for i = 0, endX - x0 - 1, stride do
		local step = if not yard and not distant and math.abs(x0 + i - wallMid) <= 14 then 1 else stride
		for j = 0, stride - 1, step do
			table.insert(columns, x0 + i + j)
		end
	end
	table.insert(columns, endX)
	local width = #columns
	local started = os.clock()
	local ox, oy, oz = centerX, hf:heightAt(centerX, z0 + span * 0.5), z0 + span * 0.5
	local origin = Vector3.new(ox, oy, oz)
	local join = math.ceil(z0 / span) * span
	local profile = if ridge then hf.horizon else nil
	local extra = if ridge then #beyond else 0
	local rows = count + extra + 1
	local grid = Grid.new(width, rows, not yard and not distant)
	local key = if hf.sun and not distant then tx .. "_" .. tz else nil
	local detail = if key and Mesh.sunlight.tiles[key] then key else nil
	local gain = (if detail then 0.25 else 1) / 255
	local estVerts = width * rows + (if grid.skirt then 2 * (width + rows) else 0)
	local positions, colors, uv = table.create(estVerts), table.create(estVerts), table.create(estVerts)
	local vy = if distant then table.create(estVerts) else nil
	local weights
	local n = 0

	for j = 0, count + extra do
		local depth = beyond[j - count]
		local z = if depth then z0 - depth else z0 + span - j * stride
		local wall = c:wallX(z)
		local cover = if not yard and not depth and endX > wall - 10 then fieldSample(hf, ceilData, wall - 0.6, z) else 0
		local base = if distant then c:wallBase(z) else 0
		if self.streaming and os.clock() - started > 0.0012 then
			task.wait()
			started = os.clock()
			if not self.parent.Parent then
				return nil
			end
		end
		for column = 1, width do
			local x = columns[column]
			local h, r, g, b, dx, dz, offset
			if depth then
				h, r, g, b = skyline(profile, hf, x, z, wall, depth)
			else
				h, dx, dz, offset = sample(hf, hData, x, z)
			end
			if distant and not depth then
				-- Recess only the bedding under the wall. The hill behind
				-- its walkway rises another fifty metres in the heightfield.
				h -= 0.54
				if hf.inset then
					local fit = Mesh.sunlight.valley
					local i, j = (x - fit.x0) / fit.step, (fit.z0 - z) / fit.step
					if i >= 0 and j >= 0 and i < fit.nx and j < fit.nz then
						h -= buffer.readu8(hf.inset, j * fit.nx + i) / 16
					end
				end
				if x > wall - 8 and x < wall + 12 then
					h = math.min(h, base + math.max(x - wall - 2, 0) * 0.86)
				end
			end
			if yard then
				local slope = clamp((math.abs(dx) + math.abs(dz) - 0.11) * 2.8)
				local shadow = clamp(0.31 * dx + 0.22 * dz)
				r = 1 + (ysR - 1) * slope
				g = 1 + (ysG - 1) * slope
				b = 1 + (ysB - 1) * slope
				r += (yshR - r) * shadow
				g += (yshG - g) * shadow
				b += (yshB - b) * shadow
			elseif not depth then
				local shade, slope, crop, stone
				r, g, b, shade, slope, crop, stone =
					groundColorRGB(ceilData, mapData, x, z, wall, dx, dz, offset, cover, hf.sun, gain)
				if stone > 0 and not distant then
					weights = weights or table.create(estVerts)
					weights[n + 1] = stone
				end
			end
			-- Weld the leading edge at full height. Sink just the part
			-- under the last complete tile to avoid depth fighting.
			if ridge and z > join then
				h -= 0.12
			end
			n += 1
			positions[n] = Vector3.new(x - ox, h - oy, z - oz)
			colors[n] = Color3.new(r, g, b)
			uv[n] = if yard
				then Vector2.new(x * 0.2, z * 0.2)
				else Vector2.new((cs * x - sn * z) / 96, (sn * x + cs * z) / 96)
			if vy then
				vy[n] = h
			end
		end
	end

	-- Skirts hide T junctions between neighbouring detail levels.
	if grid.skirt then
		for _, edge in grid.skirt do
			for _, top in edge do
				n += 1
				positions[n] = positions[top] - Vector3.yAxis * 12
				colors[n], uv[n] = colors[top], uv[top]
				if weights then
					weights[n] = weights[top]
				end
			end
		end
	end
	if self.streaming and os.clock() - started > 0.0012 then
		task.wait()
		if not self.parent.Parent then
			return nil
		end
	end
	local part, stone
	if weights then
		-- Eight metres divides both the tile width and its half-width,
		-- keeping the joints in register across tile and LOD boundaries.
		part, stone = Grid.partition(grid, positions, colors, uv, weights, 8)
		if stone then
			stone.CFrame = CFrame.new(origin * Units.studs)
			local finish = Finish.template(paving)
			if finish then
				finish:Clone().Parent = stone
			end
			if part then
				-- CloudShade clones only the moving grass, never the stone.
				stone.Archivable = false
				stone.Parent = part
			else
				-- A fully paved tile still receives the arch above it.
				part = stone
			end
		end
	else
		part = Grid.part(grid, if distant then "Valley" else "Ground", positions, colors, uv)
	end
	part.CFrame = CFrame.new(origin * Units.studs)
	if yard then
		part.Material = Enum.Material.Plastic
		part.TextureContent = texture("Grid")
	elseif part ~= stone then
		Terrain.dress(part)
	end
	if detail then
		local current = self.tiles[tx .. ":" .. tz]
		local prior = current and current.part:FindFirstChild("Cast stone")
		stoneShadow(part, grid, positions, detail, prior)
	end
	if ridge then
		part.Name = "Horizon meadow"
		return part
	end
	if distant then
		local folder = Instance.new("Folder")
		folder.Name = "Valley"
		part.Parent = folder
		-- Tree roots belong on these exact 8 m triangles. Sampling the
		-- finer riding field lets a tree hover where a sharp crest was lost.
		local function floorAt(x, z)
			local u, v = (x - x0) / stride, (z0 + span - z) / stride
			-- The south edge belongs to this tile and lands on the last row.
			local i, j = math.floor(u), math.min(count - 1, math.floor(v))
			local k = 1 + i + j * width
			u, v = u - i, v - j
			local h00, h11 = vy[k], vy[k + width + 1]
			return if u >= v
				then h00 + (u - v) * (vy[k + 1] - h00) + v * (h11 - h00)
				else h00 + (v - u) * (vy[k + width] - h00) + u * (h11 - h00)
		end
		local ok = Forest.add(
			floorAt,
			folder,
			x0,
			z0,
			span,
			self.streaming,
			function() return self.parent.Parent ~= nil end
		)
		if not ok then
			folder:Destroy()
			return nil
		end
		return folder
	end
	return part
end

function Terrain.new(parent, course, yard)
	local self = setmetatable({
		course = course,
		parent = parent,
		yard = yard,
		tiles = {},
		distant = {},
		queue = {},
		pending = {},
		workers = 0,
	}, Terrain)
	return self
end

function Terrain.preview(parent, course)
	local self = Terrain.new(parent, course, true)
	local start = course.start
	for z = math.floor((start.z - 118) / tile), math.floor((start.z + 9) / tile) do
		for x = math.floor((start.x - 42) / tile), math.floor((start.x + 42) / tile) do
			if not parent.Parent then
				return
			end
			local distance = math.abs(x * tile + tile / 2 - start.x)
			tilePart(self, x, z, if distance > tile * 0.7 then 8 else 1).Parent = parent
		end
	end
end

function Terrain:plan(point)
	local px, pz = math.floor(point.X / 16), math.floor(point.Z / 16)
	local field = self.course.hf
	-- Keep both samples of the terrain normal on complete rows.
	local front = if self.course.kind == "endless"
		then math.ceil((field.z0 - field.complete + 2) / tile) * tile
		else nil
	if px == self.x and pz == self.z and self.front == front then
		return
	end
	self.x, self.z, self.front = px, pz, front
	local want, pending = {}, {}
	local function request(x, z, level, distance, distant)
		-- The fixed title camera never sees behind the rider. Its
		-- replacement is already streaming from the actual course start.
		if self.titleOnly and z * (if distant then 192 else tile) > point.Z + 35 then
			return
		end
		local key = (if distant then "valley " else "") .. x .. ":" .. z
		local old = self.tiles[key]
		if front and distant then
			-- A provisional tile would freeze a different clamped height
			-- at each load. Never rebuild the recycled rear rows either.
			if z * 192 < front or (not old and field.rowLo > 0 and (z + 1) * 192 > field.z0 - field.rowLo) then
				return
			end
		end
		want[key] = true
		if self.pending[key] then
			if level < self.pending[key].level then
				want[key] = { x = x, z = z, level = level, key = key, distance = distance, distant = distant }
			end
			return
		end
		-- A better mesh is valid at every coarser level. Keep it until
		-- eviction instead of rebuilding the same strip behind the bike.
		if not old or old.level > level then
			table.insert(pending, { x = x, z = z, level = level, key = key, distance = distance, distant = distant })
		end
	end
	local tx, tz = math.floor(point.X / tile), math.floor(point.Z / tile)
	local radius = if self.yard then 2 else 3
	for j = -radius, radius do
		for i = -radius, radius do
			local x, z = tx + i, tz + j
			local distance = math.max(math.abs(x * tile + 32 - point.X), math.abs(z * tile + 32 - point.Z))
			local level = if distance < 84 then 1 elseif distance < 143 then 2 else 4
			if self.yard then
				if x < -4 or x > 2 then
					continue
				end
				level = if distance < 90 or (self.course.hf.nx < 600 and x >= -2 and x <= 0) then 1 else 2
			end
			request(x, z, level, distance, false)
		end
	end
	if not self.yard then
		local x0, z0 = math.floor(point.X / 192), math.floor(point.Z / 192)
		for x = x0 - 3, math.min(0, x0 + 3) do
			for z = z0 - 5, z0 + 3 do
				local dx, dz = x * 192 + 96 - point.X, z * 192 + 96 - point.Z
				local distance = math.sqrt(dx * dx + dz * dz)
				if distance > 955 then
					continue
				end
				request(x, z, 8, 240 + distance, true)
			end
		end
	end
	if front then
		local key = "ridge"
		local edge = self.tiles[key]
		want[key] = true
		if not edge or edge.front ~= front then
			local job = { x = -5, z = front / 192, level = 8, key = key, distance = 1300, distant = true, ridge = true }
			local building = self.pending[key]
			if not building then
				table.insert(pending, job)
			elseif building.z ~= job.z then
				want[key] = job
			end
		end
	end
	for key, old in self.tiles do
		if not want[key] then
			old.part:Destroy()
			self.tiles[key] = nil
			self.distant[key] = nil
		end
	end
	table.sort(pending, function(a, b) return a.distance < b.distance end)
	self.queue, self.want = pending, want
end

-- A newly parented local MeshPart can take several renders to appear.
-- Keep its predecessor just beneath it while the finer grid is uploaded.
-- Count presented frames so slow clients get the same overlap. This runs
-- off the tile worker and never delays the next stretch of ground.
local preRender = game:GetService("RunService").PreRender
local function retire(part)
	for _ = 1, 4 do
		preRender:Wait()
	end
	part:Destroy()
end

local function assemble(self, job)
	local part = tilePart(self, job.x, job.z, job.level, job.distant, job.ridge)
	if not part then
		return
	end
	if not self.parent.Parent or not self.want[job.key] then
		part:Destroy()
		return
	end
	local old = self.tiles[job.key]
	local item = { part = part, level = job.level, front = job.z * (if job.distant then 192 else tile) }
	if job.distant then
		self.distant[job.key] = item
	end
	part.Parent = self.parent
	if old then
		if self.streaming and not self.yard and not job.distant and self.parent:IsDescendantOf(workspace) then
			local prior = old.part:FindFirstChild("Cast stone")
			if prior then prior:Destroy() end
			old.part:PivotTo(old.part:GetPivot() - Vector3.yAxis * (0.06 * Units.studs))
			task.defer(retire, old.part)
		else
			old.part:Destroy()
		end
	end
	self.tiles[job.key] = item
end

-- Conversion to a MeshPart yields several times. Let other tiles make
-- progress during those waits. Jobs share a queue so a turn or a retry can
-- change the priorities between any two conversions.
local function consume(self)
	while self.parent.Parent and not self.failure do
		local job = table.remove(self.queue, 1)
		if not job then
			return
		end
		local key = job.key
		if self.pending[key] then
			continue
		end
		self.pending[key] = job
		assemble(self, job)
		self.pending[key] = nil
		local wanted = self.want[key]
		if type(wanted) == "table" then
			-- The rider got closer (or the endless frontier moved) while
			-- this job was in flight. Consume the upgrade just once. A
			-- stationary camera may never trigger another call to plan.
			self.want[key] = true
			table.insert(self.queue, 1, wanted)
		end
	end
end

local function worker(self)
	local ok, err = xpcall(consume, debug.traceback, self)
	if not ok then
		self.failure = err
	end
	self.workers -= 1
	if self.workers == 0 then
		self.busy, self.streaming = false, false
	end
end

-- A small update can start just one worker. Refill the other slots as
-- the rider crosses tile boundaries even while that first job is yielding.
local function dispatch(self, limit)
	for _ = 1, math.min(limit - self.workers, #self.queue) do
		self.workers += 1
		self.busy = true
		task.defer(worker, self)
	end
end

function Terrain:fill(rearLimit)
	self.streaming = false
	-- The opening camera looks straight down the valley. Keep the tiles
	-- behind it in their priority order, but let the first ride frame
	-- dispatch them at the normal streaming budget.
	local deferred
	if rearLimit then
		deferred = {}
		local opening = {}
		for _, job in self.queue do
			local z = job.z * (if job.distant then 192 else tile)
			table.insert(if z > rearLimit then deferred else opening, job)
		end
		self.queue = opening
	end
	if #self.queue > 0 then
		if self.yard then
			texture("Grid")
		end
		-- Keep enough tiles in flight to fill the build slots
		-- while earlier jobs wait for immutable MeshParts.
		dispatch(self, 7)
	end
	while self.busy do
		task.wait()
	end
	if self.failure then
		error(self.failure)
	end
	if deferred then
		self.queue = deferred
	end
end

function Terrain:update(point)
	if self.failure then
		error(self.failure)
	end
	self:plan(point)
	-- A lit tile yields twice to Studio for its two mesh snapshots.
	local limit = if self.course.hf.sun then 4 else 3
	if #self.queue > 0 and self.workers < limit then
		self.streaming = true
		dispatch(self, limit)
	end
end

return Terrain
