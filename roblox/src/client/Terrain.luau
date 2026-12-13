--!native
--!optimize 2
-- Resample the same triangular surface the wheels contact. The moving window
-- has one vertex per metre under the rider and progressively coarser distant tiles.
local Mesh = require(script.Parent.Mesh)
local Forest = require(script.Parent.Forest)
local Terrain = {}
Terrain.__index = Terrain
local tile = 64
local stands = require(script.Parent.Data).read("Stands")
local cs, sn = math.cos(0.41), math.sin(0.41)
local textures = {}
local gray, gold, warm = Color3.fromHex("44497D"), Color3.fromHex("DAB468"), Color3.fromHex("ECE4D3")
local cool, hot = Color3.fromHex("153C23"), Color3.fromHex("CADB4E")
local dark, teal = Color3.fromHex("10332F"), Color3.fromHex("29635A")
local blue = Color3.fromHex("7791DE")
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
	if textures[kind] then return textures[kind] end
	local grid = kind == "Grid"
	local n = if grid then 500 else 1024
	local image = assert(game:GetService("AssetService"):CreateEditableImage({ Size = Vector2.new(n, n) }))
	local pixels
	if grid then
		pixels = buffer.create(n * n * 4)
		for z = 0, n - 1 do
			for x = 0, n - 1 do
				local major = x == 0 or z == 0 or x == n - 1 or z == n - 1
				local minor = x % 100 <= 1 or z % 100 <= 1
				buffer.writeu32(pixels, 4 * (z * n + x), if major then 0xffc39a76 elseif minor then 0xffd8c0ab else 0xfffbf4f0)
			end
		end
	else
		pixels = require(script.Parent.Data).read("Sward")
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
	local i = math.floor(v / 1600 % 1 * 512) * 512 + math.floor((u + v * 0.37) / 2850 % 1 * 512)
	return smooth(0.59, 0.79, buffer.readu8(stands, 262144 + i) * (1 / 255))
end

local function surface(x, z, wall, facing, ceiling, cloud)
	local shade = math.max(math.clamp(ceiling * 1.4, 0, 1), math.clamp((x - wall - 21 + math.noise(z / 19, x / 12) * 14) / 8, 0, 1))
	local slope = if x > wall + 2 then 1 else smooth(0.17, 0.37, facing)
	local dome, tall = Terrain.stand(x, z)
	-- Two scales of cloud-edge light and the meadow's 29 x 47 m swells.
	local big = math.noise(x / 29 + 5.3, z / 47 + 1.9)
	local mid = math.noise(x / 14 + 13.1, z / 14 + 7.7)
	local fine = math.noise(x / 5.5 + 3.7, z / 5.5 + 9.1)
	local v = big * 0.46 + mid * 0.34 + fine * 0.20
	local broad = smooth(-0.18, 0.07, v)
	local crest = smooth(-0.06, 0.14, v * 0.5 + math.noise(x / 23 + 21.7, z / 39 + 8.3) * 0.5)
	local light = (0.48 + 0.63 * cloud) * (0.68 + 0.32 * slope)
	local value = light * (0.63 + 0.18 * broad + 0.19 * crest) + (dome - 0.5) * 0.14 + (tall - 0.75) * 0.15
	return shade, math.clamp(value, 0, 1)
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
	local a = buffer.readf32(ceilData, k00)
	local b = buffer.readf32(ceilData, k10)
	local d = buffer.readf32(ceilData, k01)
	local e = buffer.readf32(ceilData, k11)
	local ceiling = (a * (1 - u) + b * u) * (1 - v) + (d * (1 - u) + e * u) * v
	return surface(x, z, wall, facing, ceiling, Terrain.cloud(x, z, 0))
end

local function groundColorRGB(ceilData, mapData, x, z, wall, dx, dz, offset)
	local facing = (0.47 - dx * 0.79 - dz * 0.39) / math.sqrt(dx * dx + 1 + dz * dz)
	local shade, value = surface(x, z, wall, facing, buffer.readf32(ceilData, offset), Terrain.cloud(x, z, 0))
	local crop = buffer.readu8(mapData, offset) * (1 / 255)
	local flowers = buffer.readu8(mapData, offset + 1) * (1 / 255)
	local lane = buffer.readu8(mapData, offset + 2) * (1 / 255)
	local stone = buffer.readu8(mapData, offset + 3) * (1 / 255)
	local grain = math.noise(x / 2.4, z / 2.2, 2.8)
	local k = math.clamp(value + grain * 0.19 + lane * 0.067 + flowers * 0.16, 0, 1)
	local invCrop = 1 - crop
	local sr = coolR + (hotR - coolR) * k
	local sg = coolG + (hotG - coolG) * k
	local sb = coolB + (hotB - coolB) * k
	sr += (goldR - sr) * invCrop
	sg += (goldG - sg) * invCrop
	sb += (goldB - sb) * invCrop
	sr += (warmR - sr) * stone
	sg += (warmG - sg) * stone
	sb += (warmB - sb) * stone

	local ur = darkR + (tealR - darkR) * k
	local ug = darkG + (tealG - darkG) * k
	local ub = darkB + (tealB - darkB) * k
	ur += (grayR - ur) * invCrop
	ug += (grayG - ug) * invCrop
	ub += (grayB - ub) * invCrop
	ur += (blueR - ur) * stone
	ug += (blueG - ug) * stone
	ub += (blueB - ub) * stone

	return sr + (ur - sr) * shade, sg + (ug - sg) * shade, sb + (ub - sb) * shade
end

local function tilePart(self, tx, tz, stride, distant)
	local c, hf, yard = self.course, self.course.hf, self.yard
	local hData, ceilData, mapData = hf.h.data, hf.ceil.data, hf.map.data
	local span = if distant then 192 else tile
	local x0, z0 = tx * span, tz * span
	local count = span / stride
	-- Even the coarse rings must keep the vertical step inside the wall.
	-- Otherwise an 8 m triangle covers the rampart and its hanging flags.
	local columns = {}
	local wallMid = c:wallX(z0 + span / 2)
	for i = 0, span - 1, stride do
		local step = if not yard and not distant and math.abs(x0 + i - wallMid) <= 14 then 1 else stride
		for j = 0, stride - 1, step do
			table.insert(columns, x0 + i + j)
		end
	end
	table.insert(columns, x0 + span)
	local width = #columns
	local mesh = Mesh.editable()
	local started = os.clock()
	local ox, oy, oz = x0 + span * 0.5, hf:heightAt(x0 + span * 0.5, z0 + span * 0.5), z0 + span * 0.5
	local origin = Vector3.new(ox, oy, oz)
	local estVerts = width * (count + 1) + (if not yard and not distant then 2 * (width + count + 1) else 0)
	local verts = table.create(estVerts)
	local colors = table.create(estVerts)
	local uv = table.create(estVerts)
	local vx = if not yard and not distant then table.create(estVerts) else nil
	local vy = if not yard and not distant then table.create(estVerts) else nil
	local vz = if not yard and not distant then table.create(estVerts) else nil
	local palette = {}
	local nVerts = 0

	local function vertexRGB(x, h, z, r, g, b)
		nVerts += 1
		verts[nVerts] = mesh:AddVertex(Vector3.new(x - ox, h - oy, z - oz))
		local ri = math.floor(r * 255 + 0.5)
		local gi = math.floor(g * 255 + 0.5)
		local bi = math.floor(b * 255 + 0.5)
		local key = ri * 65536 + gi * 256 + bi
		local cid = palette[key]
		if not cid then
			cid = mesh:AddColor(Color3.new(r, g, b), 1)
			palette[key] = cid
		end
		colors[nVerts] = cid
		uv[nVerts] = mesh:AddUV(if yard then Vector2.new(x * 0.2, z * 0.2) else Vector2.new((cs * x - sn * z) * (1 / 96), (sn * x + cs * z) * (1 / 96)))
		if vx then
			vx[nVerts], vy[nVerts], vz[nVerts] = x, h, z
		end
		return nVerts
	end

	local function vertexReuseColor(x, h, z, cid)
		nVerts += 1
		verts[nVerts] = mesh:AddVertex(Vector3.new(x - ox, h - oy, z - oz))
		colors[nVerts] = cid
		uv[nVerts] = mesh:AddUV(Vector2.new((cs * x - sn * z) * (1 / 96), (sn * x + cs * z) * (1 / 96)))
		return nVerts
	end

	local pigment, coords = table.create(3), table.create(3)
	local function triangle(a, b, d)
		local f = mesh:AddTriangle(verts[a], verts[b], verts[d])
		pigment[1], pigment[2], pigment[3] = colors[a], colors[b], colors[d]
		coords[1], coords[2], coords[3] = uv[a], uv[b], uv[d]
		mesh:SetFaceColors(f, pigment)
		mesh:SetFaceUVs(f, coords)
	end

	for j = 0, count do
		local z = z0 + span - j * stride
		local wall = c:wallX(z)
		local base = if distant then c:wallBase(z) else 0
		if self.streaming and os.clock() - started > 0.0012 then
			task.wait()
			started = os.clock()
			if not self.parent.Parent then mesh:Destroy(); return nil end
		end
		for column = 1, width do
			local x = columns[column]
			local h, dx, dz, offset = sample(hf, hData, x, z)
			if distant then
				-- The rampart has its own geometry. The coarse valley stops
				-- at the wall so it cannot poke through the near battlements.
				h -= 1.25
				if x > wall - 9 then
					h = math.min(h, base + 0.12 - math.max(x - wall, 0) * 0.037)
				end
			end
			local r, g, b
			if yard then
				local slope = clamp((math.abs(dx) + math.abs(dz) - 0.11) * 2.8)
				local shadow = clamp(0.31 * dx + 0.22 * dz)
				r = 1 + (ysR - 1) * slope
				g = 1 + (ysG - 1) * slope
				b = 1 + (ysB - 1) * slope
				r += (yshR - r) * shadow
				g += (yshG - g) * shadow
				b += (yshB - b) * shadow
			else
				r, g, b = groundColorRGB(ceilData, mapData, x, z, wall, dx, dz, offset)
			end
			local v = vertexRGB(x, h, z, r, g, b)
			if column > 1 and j > 0 then
				-- Same upper-left to lower-right split as Heightfield.sample.
				triangle(v - width - 1, v - width, v)
				triangle(v - width - 1, v, v - 1)
			end
		end
	end

	-- Skirts hide T junctions between neighbouring detail levels.
	if not yard and not distant then
		for edge = 1, 4 do
			local previous, bottom
			local limit = if edge <= 2 then width - 1 else count
			for i = 0, limit do
				local top = if edge == 1 then 1 + i
					elseif edge == 2 then 1 + count * width + i
					elseif edge == 3 then 1 + i * width
					else (i + 1) * width
				local v = vertexReuseColor(vx[top], vy[top] - 12, vz[top], colors[top])
				if previous then
					triangle(previous, top, v)
					triangle(previous, v, bottom)
				end
				previous, bottom = top, v
			end
		end
	end

	if self.streaming and os.clock() - started > 0.0012 then
		task.wait()
		if not self.parent.Parent then mesh:Destroy(); return nil end
	end

	local part = Mesh.part(mesh, if distant then "Valley" else "Ground", true)
	part.CFrame = CFrame.new(origin)
	part.TextureContent = texture(if yard then "Grid" else "Meadow")
	if distant then
		local folder = Instance.new("Folder")
		folder.Name = "Valley"
		part.Parent = folder
		local items = {
			{ part = part, pos = origin, rot = CFrame.identity, size = part.Size, scaledPos = origin },
		}
		local ok = Forest.add(c, folder, x0, z0, span, items, self.streaming, function()
			return self.parent.Parent ~= nil
		end)
		if not ok then
			folder:Destroy()
			return nil
		end
		return folder, items, origin
	end
	return part
end

-- A tile's centre, trees and ground all scale about the eye. This keeps
-- occlusion, parallax and shared tile boundaries intact at low draw distances.
local function compress(tileData, eye, useBulk)
	local dist = (tileData.center - eye).Magnitude
	-- At 192 m per side a tile reaches 136 m towards the rider. Keep
	-- even its closest corner outside the 365 m of full-size gates.
	local nearest = math.max(1, dist - 136)
	local scale = math.min(1, math.ceil(32 * 378 / nearest) / 32)
	if scale == tileData.scale and tileData.parented then
		return
	end
	tileData.scale = scale
	local shift = eye * (1 - scale)
	tileData.lastShift = shift
	local items = tileData.items
	local count = #items
	if useBulk and count > 0 then
		local parts, cframes = table.create(count), table.create(count)
		for i = 1, count do
			local it = items[i]
			it.part.Size = it.size * scale
			local sp = it.pos * scale
			it.scaledPos = sp
			parts[i] = it.part
			cframes[i] = it.rot + (sp + shift)
		end
		workspace:BulkMoveTo(parts, cframes, Enum.BulkMoveMode.FireCFrameChanged)
	else
		for i = 1, count do
			local it = items[i]
			it.part.Size = it.size * scale
			local sp = it.pos * scale
			it.scaledPos = sp
			it.part.CFrame = it.rot + (sp + shift)
		end
	end
end

function Terrain:horizon(eye)
	self.eye = eye
	local cam = workspace.CurrentCamera
	local look, right, tanH
	if cam then
		local cf = cam.CFrame
		look, right = cf.LookVector, cf.RightVector
		local vp = cam.ViewportSize
		tanH = math.tan(math.rad(cam.FieldOfView * 0.5)) * (vp.X / math.max(1, vp.Y)) * 1.15
	end
	local moveParts, moveCFrames = self.moveParts, self.moveCFrames
	local n = 0
	for _, d in self.distant do
		local scale = d.scale
		if scale == 1 then continue end
		if look then
			-- 192m tile + trees has half-diagonal ~145m; 210m margin guarantees
			-- every vertex is strictly outside the frustum before skipping.
			local rel = d.center - eye
			local fwd = vector.dot(rel, look)
			if fwd < -210 then continue end
			local side = vector.dot(rel, right)
			if math.abs(side) > (if fwd > 0 then fwd * tanH else 0) + 210 then continue end
		end
		local shift = eye * (1 - scale)
		if d.lastShift == shift then continue end
		d.lastShift = shift
		local items = d.items
		for i = 1, #items do
			local it = items[i]
			n += 1
			moveParts[n] = it.part
			moveCFrames[n] = it.rot + (it.scaledPos + shift)
		end
	end
	if n > 0 then
		for i = n + 1, self.prevMoveCount do
			moveParts[i] = nil
			moveCFrames[i] = nil
		end
		self.prevMoveCount = n
		workspace:BulkMoveTo(moveParts, moveCFrames, Enum.BulkMoveMode.FireCFrameChanged)
	end
end

function Terrain.new(parent, course, yard)
	local self = setmetatable({
		course = course, parent = parent, yard = yard,
		tiles = {}, distant = {}, queue = {}, pending = {},
		moveParts = {}, moveCFrames = {}, prevMoveCount = 0,
	}, Terrain)
	return self
end

function Terrain.preview(parent, course)
	local self = Terrain.new(parent, course, true)
	local start = course.start
	for z = math.floor((start.z - 118) / tile), math.floor((start.z + 9) / tile) do
		for x = math.floor((start.x - 42) / tile), math.floor((start.x + 42) / tile) do
			if not parent.Parent then return end
			local distance = math.abs(x * tile + tile / 2 - start.x)
			tilePart(self, x, z, if distance > tile * 0.7 then 8 else 1).Parent = parent
		end
	end
end

function Terrain:plan(point)
	local px, pz = math.floor(point.X / 16), math.floor(point.Z / 16)
	if px == self.x and pz == self.z then return end
	self.x, self.z = px, pz
	self.eye = point
	local want, pending = {}, {}
	local function request(x, z, level, distance, distant)
		local key = (if distant then "valley " else "") .. x .. ":" .. z
		local old = self.tiles[key]
		local force = old and self.course.kind == "endless" and old.provisional and old.provisional < self.course.hf.rowHi - 24
		want[key] = true
		if self.pending[key] then
			if level < self.pending[key].level then
				want[key] = {x=x,z=z,level=level,key=key,distance=distance,distant=distant}
			end
			return
		end
		-- Hysteresis on downgrades keeps a wandering front wheel from
		-- alternately remeshing both sides of a patch boundary.
		if not old or force or old.level > level or old.level < level and distance > 125 then
			table.insert(pending,{x=x,z=z,level=level,key=key,distance=distance,distant=distant})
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
				if x < -4 or x > 2 then continue end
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
				if distance > 955 then continue end
				request(x, z, 8, 240 + distance, true)
			end
		end
	end
	for key, old in self.tiles do
		if not want[key] then
			old.part:Destroy()
			self.tiles[key] = nil
			self.distant[key] = nil
		elseif old.center then
			compress(old, point, true)
		end
	end
	table.sort(pending, function(a, b) return a.distance < b.distance end)
	self.queue, self.want = pending, want
end

local function assemble(self,job)
	local field = self.course.hf
	local row = field.z0 - job.z * (if job.distant then 192 else tile)
	local provisional = if row >= field.rowHi - 24 then row else nil
	local part, items, origin = tilePart(self, job.x, job.z, job.level, job.distant)
	if not part then return end
	if not self.parent.Parent or not self.want[job.key] then part:Destroy(); return end
	local old = self.tiles[job.key]
	local item = {part=part, level=job.level, provisional=provisional}
	if job.distant then
		item.center = origin
		item.items = items
		compress(item, self.eye, false)
		self.distant[job.key] = item
	end
	part.Parent = self.parent
	item.parented = true
	if old then old.part:Destroy() end
	self.tiles[job.key] = item
end

-- Conversion to a MeshPart yields several times. Let other tiles make
-- progress during those waits. Jobs share a queue so a turn or a retry can
-- change the priorities between any two conversions.
function Terrain:fill(streaming)
	if self.busy or #self.queue==0 then return end
	self.busy,self.streaming=true,streaming
	local remaining = math.min(#self.queue, if streaming then 3 else 4)
	local failed
	local function worker()
		while self.parent.Parent and not failed do
			local job = table.remove(self.queue,1)
			if not job then return end
			local key = job.key
			if self.pending[key] then continue end
			self.pending[key] = job
			assemble(self,job)
			self.pending[key] = nil
			local wanted = self.want[key]
			if type(wanted)=="table" then
				table.insert(self.queue,1,wanted)
			end
		end
	end
	texture(if self.yard then "Grid" else "Meadow")
	for _=1,remaining do
		task.defer(function()
			local ok,err = xpcall(worker,debug.traceback)
			if not ok then failed=err end
			remaining -= 1
		end)
	end
	repeat task.wait() until remaining==0
	self.busy,self.streaming=false,false
	if failed then self.failure=failed;error(failed) end
end

function Terrain:update(point)
	if self.failure then error(self.failure) end
	self:plan(point)
	if not self.busy and #self.queue > 0 then task.defer(self.fill, self, true) end
end

return Terrain