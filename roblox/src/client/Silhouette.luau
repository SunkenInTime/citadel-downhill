--!native
--!optimize 2
-- A parallel ray per sample. The field and upper surface have separate
-- vertices so no triangle can stretch from a takeoff lip to the floor.
local Units = require(script.Parent.Units)
local Mesh = require(script.Parent.Mesh)
local Field = require(script.Parent.Field)
local SunMask = require(script.Parent.SunMask)
local Course = require(game.ReplicatedStorage.Engine.world.Track).Course
local sun, east, up, span = SunMask.sun, SunMask.east, SunMask.up, SunMask.span
local cells = 12
local Silhouette = {}
Silhouette.__index = Silhouette

local function grid(m, floor, slot)
	local ids, uv, plane, colors = {}, {}, {}, {}
	local function face(a, b, c)
		local f = m:AddTriangle(ids[a], ids[b], ids[c])
		m:SetFaceUVs(f, { uv[a], uv[b], uv[c] })
		if floor then
			m:SetFaceColors(f, { colors[a], colors[b], colors[c] })
		end
	end
	for j = 0, cells do
		for i = 0, cells do
			local u, v = i / cells, j / cells
			local p = (east * (u - 0.5) + up * (0.5 - v)) * span
			local n = #ids + 1
			plane[n] = p
			ids[n] = m:AddVertex(p)
			uv[n] = m:AddUV(Vector2.new(u, (slot + v) / SunMask.slots))
			if floor then
				colors[n] = m:AddColor(Color3.new(1, 1, 1), 1)
			end
			if i > 0 and j > 0 then
				face(n - cells - 2, n - 1, n - cells - 1)
				face(n - cells - 1, n - 1, n)
			end
		end
	end
	return {
		ids = ids,
		uv = uv,
		colors = colors,
		pos = table.clone(plane),
		plane = plane,
		alpha = table.create(#ids, 1),
		texels = table.create(#ids),
	}
end

function Silhouette.new(parent, practice, slot)
	local m = Mesh.editable()
	local field, deck = grid(m, true, slot), grid(m, false, slot)
	local part, mesh = Mesh.animated(m, "Rider shadow")
	local mask = SunMask.new(practice, slot)
	part.TextureContent = Content.fromObject(mask.image)
	part.Material = Enum.Material.Plastic
	part.Transparency = 1
	part.Parent = parent
	return setmetatable({
		part = part,
		m = mesh,
		field = field,
		deck = deck,
		mask = mask,
		image = mask.image,
		practice = practice,
		hasDeck = true,
		slot = slot,
	}, Silhouette)
end

-- Solve for distance along the light ray, in metres. A ray can land a long
-- way downhill during a jump. Re-sample the slope there instead of extending
-- the tangent at the tyres across the valley.
local function landing(hf, p)
	local h = hf.h.data
	local t, scale = 0, 1 / sun.Y
	for _ = 1, 5 do
		local a = p - sun * t
		local floor = Field.height(hf, h, a.X, a.Z)
		local dx = (Field.height(hf, h, a.X + 0.5, a.Z) - floor) * 2
		local dz = (Field.height(hf, h, a.X, a.Z + 0.5) - floor) * 2
		scale = 1 / math.max(0.16, sun.Y - sun.X * dx - sun.Z * dz)
		local error = a.Y - floor
		if math.abs(error) < 0.012 then
			break
		end
		t += math.clamp(error * scale, -12, 12)
	end
	return p - sun * t, scale
end

-- A rider can cross a very narrow cast. Test the sunlight reaching the
-- chest, not the ground directly under the wheels. Above a walkway or in
-- flight the course's volumetric ceiling still determines the light.
function Silhouette.occlusion(hf, sample, covered)
	if not hf.sun and covered ~= nil then
		return if covered then 1 else 0
	end
	local height = sample.y - Field.height(hf, hf.h.data, sample.x, sample.z)
	if hf.sun and math.abs(height) < 0.55 then
		local p = landing(hf, vector.create(sample.x, sample.y + 0.9, sample.z))
		return Field.occlusion(hf, p.X, p.Z)
	end
	-- The network pose contains no lighting flags. Use the same chest
	-- height test as the local simulation for walls, jumps and Endless.
	if covered == nil then
		covered = height + 0.9 < hf:ceilingAt(sample.x, sample.z)
	end
	return if covered then 1 else 0
end

local function opacity(self, i, value)
	local field = self.field
	if field.alpha[i] ~= value then
		field.alpha[i] = value
		self.m:SetColorAlpha(field.colors[i], value)
	end
end

-- Forward and lateral axes match Course.deckHeight. Eliminate lateral
-- position: even on a curved kicker the intersection is a 1-D solve.
local function deckPoint(d, ray, df, du)
	local x, z = ray.X - d.x, ray.Z - d.z
	local u, f = x * d.cos - z * d.sin, -x * d.sin - z * d.cos
	local slope, len = d.slope, d.len
	local rate = sun.Y - df * slope
	local t = (ray.Y - d.y0 - f * slope) / math.max(0.12, rate)
	local ramp = d.kind == "ramp"
	if ramp then
		for _ = 1, 3 do
			local p = math.clamp((f - t * df) / len, 0, 1)
			local rise = d.rampH * p ^ d.rampExp
			local gradient = d.rampExp * rise / math.max(0.001, len * p)
			t += (ray.Y - d.y0 - f * slope - t * rate - rise) / math.max(0.12, rate - df * gradient)
		end
	end
	f, u = f - t * df, u - t * du
	local edge = math.min(d.halfW - math.abs(u), len - f, if ramp then f else len + f)
	f, u = math.clamp(f, if ramp then 0 else -len, len), math.clamp(u, -d.halfW, d.halfW)
	local y = d.y0 + f * slope + (if ramp then d.rampH * (f / len) ^ d.rampExp else 0)
	return vector.create(d.x + u * d.cos - f * d.sin, y, d.z - u * d.sin - f * d.cos), edge
end

local function receiver(course, origin, center, floor)
	local nearby = Course:get(course.deckB, center.Z)
	if not nearby then
		return nil
	end
	local best, closest = nil, 4
	for _, d in nearby do
		if math.abs(d.x - origin.X) > d.halfW + d.len + 32 then
			continue
		end
		local p, edge = deckPoint(d, center, -sun.X * d.sin - sun.Z * d.cos, sun.X * d.cos - sun.Z * d.sin)
		if p.Y > center.Y + 0.45 or p.Y < floor.Y - 1 then
			continue
		end
		local gap = math.max(-edge, 0)
		if gap < closest then
			best, closest = d, gap
		end
	end
	return best
end

local function onDeck(self, d, center, base)
	local deck = self.deck
	local df, du = -sun.X * d.sin - sun.Z * d.cos, sun.X * d.cos - sun.Z * d.sin
	for i, v in deck.plane do
		local p, edge = deckPoint(d, center + v, df, du)
		local offset = p - center
		-- Re-project after clipping to the sides and lip. This preserves
		-- the scale of the part of the wheel still touching the ramp.
		deck.texels[i] = Vector2.new(
			math.clamp(0.5 + vector.dot(offset, east) / span, 0, 1),
			(self.slot + math.clamp(0.5 - vector.dot(offset, up) / span, 0, 1)) / SunMask.slots
		)
		deck.pos[i] = p - base + Vector3.yAxis * (if self.practice then 0.062 else 0.08)
		opacity(self, i, math.clamp(0.5 - edge * 3, 0, 1))
	end
	self.m:BatchSetValues(deck.uv, deck.texels)
	self.m:BatchSetValues(deck.ids, deck.pos)
	self.hasDeck = true
end

function Silhouette:update(rider, course, origin, hit, height, visibility, repaint)
	local hf, field = course.hf, self.field
	local lane = if hf.sun and not hit.walkway and not hit.deck then 0 else rider.lane or 0
	local gain = if self.practice then 0.43 else 0.66 * (1 - lane * 0.95)
	gain *= visibility * (1 - math.clamp((height - 2) / 15, 0, 1))
	if gain < 0.025 then
		self.part.Transparency = 1
		return
	end
	local center = rider.root * Vector3.new(0, 0.92, 0)
	local base, scale = landing(hf, center)
	local d = hit.deck or receiver(course, origin, center, base)
	local stone = not d
		and (hit.walkway or hit.stone and math.abs(origin.Y - Field.height(hf, hf.h.data, origin.X, origin.Z)) > 0.25)
	local cover = 0
	if stone then
		local n = vector.create(hit.nx, hit.ny, hit.nz)
		local ray = sun / math.max(0.16, vector.dot(n, sun))
		base = center - ray * vector.dot(center - origin, n) + n * 0.056
		for i, v in field.plane do
			field.pos[i] = v - ray * vector.dot(v, n)
			opacity(self, i, 1)
		end
	else
		if not self.practice then
			cover = Field.map(hf, hf.map.data, base.X, base.Z, 0) * (1 - Field.map(hf, hf.map.data, base.X, base.Z, 3))
		end
		local h = hf.h.data
		local lift = if self.practice then 0.054 else 0.036 + 0.239 * cover
		for i, v in field.plane do
			local p = base + v
			for _ = 1, 3 do
				local delta = Field.height(hf, h, p.X, p.Z) + lift - p.Y
				p += sun * math.clamp(delta * scale, -5, 5)
				if math.abs(delta) < 0.018 then
					break
				end
			end
			field.pos[i] = vector.create(p.X, Field.height(hf, h, p.X, p.Z) + lift, p.Z) - base
			-- When the wheel is in sun and the cape is in shade, darken
			-- only the part of the ground still receiving direct light.
			if hf.sun and not d then
				opacity(self, i, 1 - Field.occlusion(hf, p.X, p.Z) * 0.96)
			end
		end
	end
	self.m:BatchSetValues(field.ids, field.pos)
	if d then
		onDeck(self, d, center, base)
	elseif self.hasDeck then
		for i in self.deck.ids do
			self.deck.pos[i] = vector.zero
			if not hf.sun then
				opacity(self, i, 1)
			end
		end
		self.m:BatchSetValues(self.deck.ids, self.deck.pos)
		self.hasDeck = false
	end
	-- The last occupant of a pooled slot may have left the ground out
	-- of view. Refresh the first visible frame even between pose ticks.
	if repaint or self.part.Transparency == 1 then
		self.mask:paint(rider, center, 2 + math.round(cover * 1.25 + height * 0.51))
	end
	self.part.CFrame = CFrame.new(base * Units.studs)
	self.part.Transparency = 1 - gain
end

return Silhouette
