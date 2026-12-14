--!native
--!optimize 2
-- Moving obstacles are boxes. Project their corners, walk the footprint in
-- order, and feather its perimeter. Only the moving vertices change. This
-- leaves the per-frame editable image upload for the much finer rider mask.
local Field = require(script.Parent.Field)
local Mesh = require(script.Parent.Mesh)
local YardShade = require(script.Parent.YardShade)
local MovingShade = {}
MovingShade.__index = MovingShade

local function box(group, lo, hi)
	local corners = {}
	for _, x in { lo.X, hi.X } do
		for _, y in { lo.Y, hi.Y } do
			for _, z in { lo.Z, hi.Z } do
				table.insert(corners, vector.create(x, y, z))
			end
		end
	end
	table.insert(group, corners)
end

local function prop(name)
	local group = {}
	for _, b in Mesh.propBoxes[name] do
		box(group, vector.create(b[1], b[2], b[3]), vector.create(b[4], b[5], b[6]))
	end
	return group
end

function MovingShade.boards(faces)
	local group = {}
	-- Blocks.box starts with the upper and lower faces. Ignore painted
	-- stripes and the sliding belt graphics, which sit flush with the floor.
	local lo, hi
	for i = 1, #faces, 6 do
		local a, b, c = faces[i][2], faces[i + 1][2], faces[i][4]
		if a[2] - b[2] < 0.075 then
			continue
		end
		local bottom = vector.create(a[1], b[2], c[3])
		local top = vector.create(c[1], a[2], a[3])
		-- The painted board and its backing share a footprint. Merge
		-- overlapping layers so they cast one shadow, even when tilted.
		if
			lo
			and lo.X == bottom.X
			and lo.Z == bottom.Z
			and hi.X == top.X
			and hi.Z == top.Z
			and top.Y >= lo.Y
			and bottom.Y <= hi.Y
		then
			lo, hi = vector.min(lo, bottom), vector.max(hi, top)
		else
			if lo then
				box(group, lo, hi)
			end
			lo, hi = bottom, top
		end
	end
	if lo then
		box(group, lo, hi)
	end
	if #group > 0 then
		return group
	end
end

local function allocate(m, group, solid, clear)
	if not group then
		return
	end
	local ids, colors = {}, {}
	local function tri(a, b, c)
		m:SetFaceColors(m:AddTriangle(ids[a], ids[b], ids[c]), { colors[a], colors[b], colors[c] })
	end
	for _ = 1, #group do
		local offset = #ids
		for i = 1, 16 do
			local a = i * math.pi / 4
			local r = if i <= 8 then 0.85 else 1
			table.insert(ids, m:AddVertex(vector.create(math.cos(a) * r, math.sin(2 * a) * r, math.sin(a) * r)))
			table.insert(colors, if i <= 8 then solid else clear)
		end
		for i = 1, 8 do
			local a, b = offset + i, offset + i % 8 + 1
			if i > 1 and i < 8 then
				tri(offset + 1, a, b)
			end
			tri(a, b, b + 8)
			tri(a, b + 8, a + 8)
		end
	end
	group.ids, group.pos = ids, table.create(#ids, vector.zero)
	group.cf = false
end

function MovingShade.new(whitebox)
	local m = Mesh.editable()
	local tint = Color3.fromHex("133267")
	local solid, clear = m:AddColor(tint, 1), m:AddColor(tint, 0)
	for _, model in whitebox.props do
		model.shadow = prop(model.item.kind)
		allocate(m, model.shadow, solid, clear)
		if model.frame then
			model.stand = prop("frame")
			allocate(m, model.stand, solid, clear)
		end
	end
	for _, mover in whitebox.movers do
		allocate(m, mover.shadow, solid, clear)
	end
	if #m:GetVertices() == 0 then
		Mesh.release(m)
		return nil
	end
	local part, fixed = Mesh.animated(m, "Moving shadows")
	part.Material = Enum.Material.Plastic
	part.Transparency = 0.74
	part.Destroying:Once(function()
		fixed:Destroy()
	end)
	part.Parent = whitebox.parent
	return setmetatable({ mesh = fixed, hf = whitebox.course.hf, corners = {}, ring = {} }, MovingShade)
end

local function earlier(a, b)
	return a.X < b.X or (a.X == b.X and a.Y < b.Y)
end

local function append(ring, n, start, next)
	while n > start and vector.cross(ring[n] - ring[n - 1], next - ring[n]).Z <= 0.00001 do
		n -= 1
	end
	ring[n + 1] = next
	return n + 1
end

local function floorPoint(hf, p)
	local y = Field.height(hf, hf.h.data, p.X, p.Y)
	return vector.create(p.X, y + 0.049, p.Y)
end

local function cast(self, points, cf, scale, pos, offset)
	local hf, projected, ring = self.hf, self.corners, self.ring
	local peak = 0
	for i, p in points do
		local w = cf * (p * scale)
		local q = YardShade.project(hf, w.X, w.Y, w.Z)
		projected[i] = vector.create(q.X, q.Y, 0)
		peak = math.max(peak, q.Z)
	end
	table.sort(projected, earlier)
	local n = 0
	for i = 1, 8 do
		n = append(ring, n, 1, projected[i])
	end
	local edge = n
	for i = 7, 1, -1 do
		n = append(ring, n, edge, projected[i])
	end
	n -= 1
	if n < 3 or peak < 0.045 then
		for i = 1, 16 do
			pos[offset + i] = vector.zero
		end
		return
	end
	local fade = math.min(0.16, 0.054 + peak * 0.021)
	for i = 1, n do
		local p = ring[i]
		local incoming = vector.normalize(p - ring[if i == 1 then n else i - 1])
		local outgoing = vector.normalize(ring[i % n + 1] - p)
		local v = incoming + outgoing
		local normal = vector.create(v.Y, -v.X, 0) * (fade / math.max(0.72, 1 + vector.dot(incoming, outgoing)))
		pos[offset + i] = floorPoint(hf, p - normal * 0.4)
		pos[offset + i + 8] = floorPoint(hf, p + normal)
	end
	for i = n + 1, 8 do
		pos[offset + i], pos[offset + 8 + i] = pos[offset + n], pos[offset + 8 + n]
	end
end

function MovingShade:pose(group, cf, scale)
	if not group or (group.cf == cf and group.scale == scale) then
		return
	end
	group.cf, group.scale = cf, scale
	if cf then
		for i = 1, #group do
			cast(self, group[i], cf, scale or Vector3.one, group.pos, (i - 1) * 16)
		end
	else
		for i = 1, #group.ids do
			group.pos[i] = vector.zero
		end
	end
	self.mesh:BatchSetValues(group.ids, group.pos)
end

return MovingShade
