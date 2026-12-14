--!native
--!optimize 2
-- Short-range sun shadow. At the valley scale the entire wheel is a
-- fraction of a stud. Draw one coverage mask in the plane of the sun:
-- the rims, joints and cloth can overlap without darkening one another.
local Units = require(script.Parent.Units)
local Mesh = require(script.Parent.Mesh)
local Field = require(script.Parent.Field)
local sun = Vector3.new(unpack(require(game.ReplicatedStorage.Engine.config.look).SUN_DIR)).Unit
local east = Vector3.new(sun.Z, 0, -sun.X).Unit
local up = sun:Cross(east)
local size, span, cells = 80, 3.6, 8
local density, mid = size / span, size / 2
local maxReach = 9
local padding = maxReach * 2
local pitch = size + 2 * padding
local originIndex = padding * (pitch + 1)
local Silhouette = {}
Silhouette.__index = Silhouette
local bind = {}
for name, node in Mesh.nodes do
	bind[name] = Vector3.new(unpack(node.offset))
end

local rim = {}
for i = 0, 16 do
	local angle = i * math.pi / 8
	rim[i] = vector.create(0, 0.32 * math.sin(angle), 0.32 * math.cos(angle))
end

function Silhouette.new(parent, practice)
	local m = Mesh.editable()
	local ids, uv, plane = {}, {}, {}
	local function face(a, b, c) m:SetFaceUVs(m:AddTriangle(ids[a], ids[b], ids[c]), { uv[a], uv[b], uv[c] }) end
	for j = 0, cells do
		for i = 0, cells do
			local u, v = i / cells, j / cells
			local p = (east * (u - 0.5) + up * (0.5 - v)) * span
			local n = #ids + 1
			plane[n] = p
			ids[n] = m:AddVertex(p)
			uv[n] = m:AddUV(Vector2.new(u, v))
			if i > 0 and j > 0 then
				face(n - cells - 2, n - 1, n - cells - 1)
				face(n - cells - 1, n - 1, n)
			end
		end
	end
	local part, mesh = Mesh.animated(m, "Rider shadow")
	local image = assert(game.AssetService:CreateEditableImage({ Size = Vector2.new(size, size) }))
	local blank = buffer.create(size * size * 4)
	local tint = if practice then 0x84391a else 0x4b2809
	for i = 0, size * size - 1 do
		buffer.writeu32(blank, i * 4, tint)
	end
	part.TextureContent = Content.fromObject(image)
	part.Transparency = 1
	part.Parent = parent
	return setmetatable({
		part = part,
		m = mesh,
		ids = ids,
		plane = plane,
		pos = table.clone(plane),
		image = image,
		mask = buffer.create(pitch * pitch),
		rows = buffer.create(pitch * pitch),
		pixels = buffer.create(size * size * 4),
		blank = blank,
		practice = practice,
	}, Silhouette)
end

local function stamp(mask, a, b, r)
	local x, y = a.X, a.Y
	local dx, dy = b.X - x, b.Y - y
	local inv = 1 / math.max(0.0001, dx * dx + dy * dy)
	local lo = math.max(1, math.floor(math.min(x, b.X) - r))
	local hi = math.min(size - 2, math.ceil(math.max(x, b.X) + r))
	local top = math.max(1, math.floor(math.min(y, b.Y) - r))
	local bottom = math.min(size - 2, math.ceil(math.max(y, b.Y) + r))
	local limit = (r + 0.5) ^ 2
	for j = top, bottom do
		local v = j - y
		for i = lo, hi do
			local u = i - x
			local k = math.clamp((u * dx + v * dy) * inv, 0, 1)
			local d2 = (u - k * dx) ^ 2 + (v - k * dy) ^ 2
			if d2 < limit then
				local a = math.min(255, math.floor((r + 0.5 - math.sqrt(d2)) * 255))
				local index = originIndex + j * pitch + i
				if a > buffer.readu8(mask, index) then
					buffer.writeu8(mask, index, a)
				end
			end
		end
	end
end

-- The light reaches bare stone at a single height. In the meadow
-- the same shadow lands at the tips, along the stems and at the roots.
-- Spread it across the blade height before compositing with the grass.
-- A tent filter has a second difference of [1, -2, 1] at -r, 0, r.
-- Integrating twice gives a constant number of reads per output pixel
-- even for the wide penumbra. Padded texels are always transparent.
local function feather(self, reach, left, right, top, bottom)
	local src, tmp, rgba = self.mask, self.rows, self.pixels
	buffer.fill(tmp, 0, 0)
	buffer.copy(rgba, 0, self.blank)
	local x0, x1 = math.max(1, math.floor(left)), math.min(size - 2, math.ceil(right))
	local y0, y1 = math.max(1, math.floor(top)), math.min(size - 2, math.ceil(bottom))
	local scale = 1 / (reach * reach)
	for y = y0, y1 do
		local base = originIndex + y * pitch
		local slope, value = 0, 0
		for i = base + x0 - reach, base + x1 + reach - 2 do
			slope += buffer.readu8(src, i - reach) + buffer.readu8(src, i + reach) - 2 * buffer.readu8(src, i)
			value += slope
			buffer.writeu8(tmp, i + 1, math.round(value * scale))
		end
	end
	local offset = reach * pitch
	for x = math.max(1, x0 - reach + 1), math.min(size - 2, x1 + reach - 1) do
		local slope, value = 0, 0
		for y = y0 - reach, math.min(size - 3, y1 + reach - 2) do
			local i = originIndex + x + y * pitch
			slope += buffer.readu8(tmp, i - offset) + buffer.readu8(tmp, i + offset) - 2 * buffer.readu8(tmp, i)
			value += slope
			if y >= 0 then
				buffer.writeu8(rgba, ((y + 1) * size + x) * 4 + 3, math.round(value * scale))
			end
		end
	end
	self.image:WritePixelsBuffer(Vector2.zero, self.image.Size, rgba)
end

local function paint(self, rider, center, cover)
	local mask = self.mask
	buffer.fill(mask, 0, 0)
	local function project(world)
		local d = world - center
		return vector.create(mid + vector.dot(d, east) * density, mid - vector.dot(d, up) * density, 0)
	end
	local root, rig = rider.root, rider.rig
	local function joint(name, offset) return project(root * (rig[name] * (bind[name] + (offset or vector.zero)))) end
	local left, right, top, bottom = size, 0, size, 0
	local function line(a, b, width)
		local r = density * width
		left = math.min(left, math.min(a.X, b.X) - r)
		right = math.max(right, math.max(a.X, b.X) + r)
		top = math.min(top, math.min(a.Y, b.Y) - r)
		bottom = math.max(bottom, math.max(a.Y, b.Y) + r)
		stamp(mask, a, b, r)
	end
	local function wheel(name)
		local frame, hub = root * rig[name], bind[name]
		local start = project(frame * (hub + rim[0]))
		for i = 1, 16 do
			local finish = project(frame * (hub + rim[i]))
			line(start, finish, 0.033)
			start = finish
		end
		return project(frame * hub)
	end
	local rear, front = wheel("RearWheel"), wheel("FrontWheel")
	local crank, fork = joint("CrankGroup"), joint("ForkGroup")
	local hips, neck = joint("Pelvis"), joint("Head")
	line(rear, crank, 0.035)
	line(rear, hips, 0.036)
	line(crank, hips, 0.044)
	line(hips, fork, 0.045)
	line(crank, fork, 0.048)
	line(fork, front, 0.043)
	line(hips, neck, 0.18)
	line(neck, joint("Head", vector.create(0, 0.16, -0.06)), 0.115)
	for _, side in { "L", "R" } do
		local elbow, shoulder = joint("Forearm" .. side), joint("UpperArm" .. side)
		local ankle, knee = joint("Boot" .. side), joint("Shin" .. side)
		line(shoulder, elbow, 0.076)
		line(elbow, joint("Forearm" .. side, vector.create(0, -0.08, -0.27)), 0.048)
		line(joint("Thigh" .. side), knee, 0.103)
		line(knee, ankle, 0.074)
		line(ankle, joint("Boot" .. side, vector.create(0, -0.055, -0.147)), 0.064)
	end
	local cape = rider.cape
	local origin = cape.part.Position / Units.studs
	for j = 0, cape.rows - 1 do
		local first = j * cape.cols + 1
		local a = project(origin + cape.points[first])
		for k = 3, cape.cols - 1, 3 do
			local b = project(origin + cape.points[first + k])
			line(a, b, 0.043)
			a = b
		end
	end
	feather(self, 2 + math.round((maxReach - 2) * cover), left, right, top, bottom)
end

function Silhouette:update(rider, course, origin, normal, height)
	local lane = rider.lane or 0
	local gain = if self.practice then 0.28 else 0.51 * (1 - lane * 0.95)
	gain *= 1 - math.clamp(height / 9, 0, 1)
	local incidence = sun:Dot(normal)
	if incidence <= 0.12 or gain < 0.025 then
		self.part.Transparency = 1
		return
	end
	local center = rider.root * Vector3.new(0, 0.92, 0)
	local light = sun / math.max(0.23, incidence)
	local offset = center - origin
	local hf = course.hf
	local onField = not self.practice and math.abs(origin.Y - Field.height(hf, hf.h.data, origin.X, origin.Z)) < 0.25
	local cover = if onField
		then Field.map(hf, hf.map.data, origin.X, origin.Z, 0) * (1 - Field.map(hf, hf.map.data, origin.X, origin.Z, 3))
		else 0
	local lift = 0.026 + 0.209 * cover
	local base = offset - light * (offset:Dot(normal) - lift)
	for i, vertex in self.plane do
		local d = vertex - light * vertex:Dot(normal)
		if onField then
			-- Follow the actual receiver when rolling over a crest.
			local p = origin + base + d
			local ground = Field.height(hf, hf.h.data, p.X, p.Z) + lift
			d += light * math.clamp(ground - p.Y, -0.8, 0.8)
		end
		self.pos[i] = d
	end
	self.m:BatchSetValues(self.ids, self.pos)
	self.part.CFrame = CFrame.new((base + origin) * Units.studs)
	self.part.Transparency = 1 - gain
	paint(self, rider, center, cover)
end

return Silhouette
