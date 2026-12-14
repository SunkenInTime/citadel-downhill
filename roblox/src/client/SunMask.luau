--!native
--!optimize 2
-- The whole bike occupies less than a stud in the valley. Rasterise its
-- silhouette once in sunlight space, independent of the camera and of
-- Studio's shadow cascade resolution. Overlaps don't compound the tint.
local triangle = require(script.Parent.ShadowRaster).fill
local Mesh = require(script.Parent.Mesh)
local sun = Vector3.new(unpack(require(game.ReplicatedStorage.Engine.config.look).SUN_DIR)).Unit
local east = Vector3.new(sun.Z, 0, -sun.X).Unit
local up = sun:Cross(east)
local size, span = 144, 3.6
local density, mid = size / span, (size - 1) / 2
local maxReach = 9
local padding = maxReach * 2
local pitch = size + 2 * padding
local originIndex = padding * (pitch + 1)
-- One sheet for the local bike and five pooled visitors. Every bike has
-- its own 144 px square, updated in place without racing separate uploads.
local slots = 6
local square = Vector2.new(size, size)
local sheet, blanks = nil, {}
local SunMask = { sun = sun, east = east, up = up, span = span, slots = slots }
SunMask.__index = SunMask

local bind = {}
for name, node in Mesh.nodes do
	bind[name] = Vector3.new(unpack(node.offset))
end

local shapes = {}
for name, shape in Mesh.caster do
	local points = {}
	for i, p in shape.vertices do
		points[i] = vector.create(p[1], p[2], p[3]) * 0.001
	end
	shapes[name] = { points = points, triangles = shape.triangles }
end

local rim = {}
for i = 0, 28 do
	local a = i * math.pi / 14
	rim[i] = vector.create(0, 0.32 * math.sin(a), 0.32 * math.cos(a))
end

function SunMask:palette(practice)
	if blanks[practice] then
		self.blank = blanks[practice]
		return
	end
	local blank = buffer.create(size * size * 4)
	local tint = if practice then 0x64230d else 0x3a2009
	for i = 0, size * size - 1 do
		buffer.writeu32(blank, i * 4, tint)
	end
	blanks[practice], self.blank = blank, blank
end

function SunMask.new(practice, slot)
	if not sheet then
		sheet = Mesh.image("Rider shadows", Vector2.new(size, size * slots))
	end
	local self = setmetatable({
		projected = {},
		image = sheet,
		offset = Vector2.new(0, slot * size),
		size = square,
		mask = buffer.create(pitch * pitch),
		rows = buffer.create(pitch * pitch * 2),
		pixels = buffer.create(size * size * 4),
	}, SunMask)
	self:palette(practice)
	return self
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
	-- Clip each scanline to the strip containing a long diagonal tube.
	-- Skip the extra arithmetic on the short segments around a rim.
	local clip = hi - lo > 7 and math.abs(dy) > 1
	local slope = if clip then dx / dy else 0
	local half = (r + 0.5) * math.sqrt(1 + slope * slope)
	for j = top, bottom do
		local v = j - y
		local first, last = lo, hi
		if clip then
			local axis = x + v * slope
			first, last = math.max(lo, math.ceil(axis - half)), math.min(hi, math.floor(axis + half))
		end
		for i = first, last do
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
		-- Most rows only contain part of a rim, limb or fold of silk.
		local a, b = base + x0, base + x1
		while a <= b and buffer.readu32(src, a) == 0 do
			a += 4
		end
		while b >= a and buffer.readu32(src, b - 3) == 0 do
			b -= 4
		end
		if b < a then
			continue
		end
		for i = a - reach, b + reach - 2 do
			slope += buffer.readu8(src, i - reach) + buffer.readu8(src, i + reach) - 2 * buffer.readu8(src, i)
			value += slope
			buffer.writeu16(tmp, 2 * (i + 1), math.round(value * scale))
		end
	end
	-- Integrate two columns in one pass. Each final tent sum fits
	-- in 16 bits (at most 255 * 9^2), so the low column never
	-- carries into its neighbour when we extract the two values.
	local offset = reach * pitch * 2
	local first = math.max(1, x0 - reach + 1)
	local last = math.min(size - 2, x1 + reach - 1)
	local yStart, yEnd = y0 - reach, math.min(size - 3, y1 + reach - 2)
	for x = first, last, 2 do
		local slope, value = 0, 0
		local out = ((yStart + 1) * size + x) * 4 + 3
		for i = (originIndex + x + yStart * pitch) * 2, (originIndex + x + yEnd * pitch) * 2, 2 * pitch do
			slope += buffer.readu32(tmp, i - offset) + buffer.readu32(tmp, i + offset) - 2 * buffer.readu32(tmp, i)
			value += slope
			if out >= 4 * size and value ~= 0 then
				buffer.writeu8(rgba, out, math.round(bit32.band(value, 65535) * scale))
				if x < last then
					buffer.writeu8(rgba, out + 4, math.round(bit32.rshift(value, 16) * scale))
				end
			end
			out += size * 4
		end
	end
	self.image:WritePixelsBuffer(self.offset, square, rgba)
end

function SunMask:paint(rider, center, reach)
	local mask, points = self.mask, self.projected
	buffer.fill(mask, 0, 0)
	local left, right, top, bottom = size, 0, size, 0
	local function project(world)
		local d = world - center
		local x, y = mid + vector.dot(d, east) * density, mid - vector.dot(d, up) * density
		left, right = math.min(left, x), math.max(right, x)
		top, bottom = math.min(top, y), math.max(bottom, y)
		return vector.create(x, y, 0)
	end

	local root, rig = rider.root, rider.rig
	for name, shape in shapes do
		local cf = root * rig[name]
		for i, p in shape.points do
			points[i] = project(cf * p)
		end
		local indices = shape.triangles
		for i = 1, #indices, 3 do
			local a, b, c = points[indices[i]], points[indices[i + 1]], points[indices[i + 2]]
			if vector.cross(b - a, c - a).Z < 0 then
				triangle(mask, a, b, c, size, pitch, originIndex)
			end
		end
	end

	-- Thin curved tubes need sub-pixel coverage. The spinning wheels,
	-- cranks, fork and grips use the same pivots as the visible parts.
	local function line(a, b, radius)
		stamp(mask, a, b, density * radius)
	end
	local function joint(name, offset)
		return project(root * (rig[name] * (bind[name] + (offset or vector.zero))))
	end
	local function wheel(name)
		local frame, hub = root * rig[name], bind[name]
		local centerPoint = project(frame * hub)
		local start = project(frame * (hub + rim[0]))
		for i = 1, #rim do
			local finish = project(frame * (hub + rim[i]))
			line(start, finish, 0.031)
			if i % 4 == 0 then
				line(centerPoint, finish, 0.004)
			end
			start = finish
		end
		line(centerPoint, centerPoint, 0.051)
		return centerPoint
	end
	local rear, front = wheel("RearWheel"), wheel("FrontWheel")
	local crank, fork, saddle = joint("CrankGroup"), joint("ForkGroup"), joint("Saddle")
	local seat = joint("FrameGroup", vector.create(0, 0.79, 0.207))
	line(rear, crank, 0.023)
	line(rear, seat, 0.021)
	line(crank, saddle, 0.029)
	line(saddle, joint("Saddle", vector.create(0, 0, -0.15)), 0.049)
	line(seat, fork, 0.029)
	line(crank, fork, 0.037)
	line(crank, crank, 0.087)
	line(fork, front, 0.032)
	local stem = joint("ForkGroup", vector.create(0, 0.153, -0.078))
	line(fork, stem, 0.021)
	for side = -1, 1, 2 do
		line(stem, joint("ForkGroup", vector.create(side * 0.304, 0.153, -0.078)), 0.02)
		line(crank, joint(if side == 1 then "PedalRight" else "PedalLeft"), 0.019)
	end

	local cape = rider.cape
	local cols = cape.cols
	for i, p in cape.points do
		local c = project(cape.origin + p)
		points[i] = c
		if i > cols and (i - 1) % cols ~= 0 then
			local a = points[i - cols - 1]
			triangle(mask, a, points[i - 1], c, size, pitch, originIndex)
			triangle(mask, a, c, points[i - cols], size, pitch, originIndex)
		end
	end
	-- Include the anti-aliased tube radius in the filter bounds.
	feather(self, math.clamp(reach, 1, maxReach), left - 5, right + 5, top - 5, bottom + 5)
end

return SunMask
