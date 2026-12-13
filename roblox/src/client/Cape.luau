--!native
--!optimize 2
-- Solve the web cloth in a frame that follows the bike. The solver keeps
-- world axes and air speed, even if a long frame skips some simulation time.
local Units = require(script.Parent.Units)
local Assets = game:GetService("AssetService")
local E = game:GetService("ReplicatedStorage").Engine
local wind = require(E.config.tuning).CAPE_SIM
local cut = require(E.sim.cape.ClothSim).CAPE_CLOTH
local tickLength = 1 / 120
local CapeCloth = require(script.Parent.CapeCloth)
local Mesh = require(script.Parent.Mesh)
local Cape = {}
Cape.__index = Cape

-- Gold thread and red wool respond differently in the blue shade of
-- the wall. A 2x2 atlas lets them change colour independently without
-- another layer of triangles or a second cloth simulation.
local embroidery
local patchSize = 384
local function atlas(u, v, tile)
	local side = patchSize - 6
	return Vector2.new((3 + u * side) / patchSize + tile % 2, (3 + v * side) / patchSize + math.floor(tile / 2))
		* 0.5
end

local function fabric()
	if embroidery then return embroidery end
	local n = patchSize * 2
	local image = assert(Assets:CreateEditableImage({ Size = Vector2.new(n, n) }))
	local pixels = buffer.create(n * n * 4)
	for i = 0, patchSize - 1 do
		local v = math.clamp((i - 2.5) / (patchSize - 6), 0, 1)
		local width = cut.widthTop + (cut.widthBottom - cut.widthTop) * v ^ cut.yoke
		local y = math.abs((v - 0.61) * cut.length)
		for j = 0, patchSize - 1 do
			local x = math.abs(math.clamp((j - 2.5) / (patchSize - 6), 0, 1) - 0.5) * width
			local r = math.sqrt(x * x + y * y)
			local point = math.min(x + 0.215 * y, y + 0.31 * x)
			local edge = math.min(width * 0.5 - x, (1 - v) * cut.length)
			local gold = (point < 0.061 and r > 0.024)
				or math.abs(r - 0.155) < 0.007
				or math.abs(edge - 0.035) < 0.011
				or math.abs(edge - 0.06) < 0.0035
			local k = (i * n + j) * 4
			local cord = if (i + j) % 4 < 2 then 3 else -2
			local thread = math.clamp(math.floor(6 * v + math.noise(j * 0.25, i * 0.25) * 5 + cord), -10, 8)
			local step = patchSize * 4
			local weave = thread * 257
			buffer.writeu32(pixels, k, if gold then 0xffbdf4ff else 0xff273ff7 + weave)
			buffer.writeu32(pixels, k + step, if gold then 0xffadeeff else 0xff3033de + weave)
			buffer.writeu32(pixels, k + step * n, if gold then 0xff9ce8ff else 0xff3925c6 + weave)
			buffer.writeu32(pixels, k + step * (n + 1), if gold then 0xff8ce2ff else 0xff4017af + weave)
		end
	end
	image:WritePixelsBuffer(Vector2.zero, image.Size, pixels)
	embroidery = Mesh.freeze(image)
	return embroidery
end

local function panel(m, verts, uv, colors, a, b, c)
	local face = m:AddTriangle(verts[a], verts[b], verts[c])
	m:SetFaceUVs(face, { uv[a], uv[b], uv[c] })
	m:SetFaceColors(face, { colors[a], colors[b], colors[c] })
end

local heights = {}
local function dorsalFields()
	local fields = {}
	for i, field in Mesh.backs do
		local f = table.clone(field)
		if not heights[i] then heights[i] = require(E.Compat).dense(field.z) end
		f.z = heights[i]
		fields[i] = f
	end
	return fields
end

-- MeshPart.Color has no effect on this textured cloth. Paint the smooth
-- transition into the wall shadow, including its embroidery, in the vertex
-- colours. The signed light term keeps the glowing back of a fold distinct
-- from its directly lit face (CapeView's wrapped lobe and transmittance).
local look = require(E.config.look)
local dye = look.CAPE
local sun = Vector3.new(unpack(look.SUN_DIR))
local function smooth(a, b, x)
	local t = math.clamp((x - a) / (b - a), 0, 1)
	return t * t * (3 - 2 * t)
end
local function color(hex)
	return Color3.fromRGB(bit32.rshift(hex, 16), bit32.extract(hex, 8, 8), bit32.band(hex, 255))
end
local levels = 64
local stride = levels * 5
local shadeLUT = {}
do
	local deep, fold, mid = color(dye.foldDeep), color(dye.fold), color(dye.mid)
	local lit, glow, hem = color(dye.lit), color(dye.trans), color(dye.hem)
	for band = 0, 16 do
		local occluded = band / 16
		local vis = 1 - occluded
		for shape = 0, 4 do
			local trough = math.max(0, shape - 2) * 0.5
			local crest = math.max(0, 2 - shape) * 0.5
			for i = 0, levels - 1 do
				local dot = i / 31.5 - 1
				local wrapped = math.clamp((dot + 0.22) / 1.22, 0, 1)
				local d = math.min(1, wrapped ^ 1.5 * (1 - trough * 0.6) + crest * wrapped * 0.14)
				local shadow = deep:Lerp(fold, 0.53 + 0.47 * smooth(0, 0.14, d))
				local c = shadow:Lerp(mid, smooth(0.16, 0.5, d)):Lerp(lit, smooth(0.5, 0.8, d))
				c = c:Lerp(hem, 0.4 * smooth(0.8, 1, d)):Lerp(glow, smooth(0.12, 0.72, -dot) * dye.transGain)
				c = c:Lerp(deep, trough * 0.6 * (1 - d * 0.6))
				local light = (0.99 + dot * 0.06 + crest * 0.04 - trough * 0.09) * occluded
				shadeLUT[stride * band + levels * shape + i] = Color3.new(
					math.min(1, (c.R * 1.12 + d * 0.03) * vis + (dye.laneDim + 0.04) * light),
					math.min(1, (0.425 + c.G * 2.22) * vis + 0.66 * light),
					math.min(1, (0.51 + c.B * 1.78) * vis + 0.72 * light)
				)
			end
		end
	end
end

local offsets = {}
for name, node in Mesh.nodes do
	offsets[name] = Vector3.new(unpack(node.offset))
end
local spacer = Vector3.new(0, wind.collarUp, wind.collarBack)
local anchorOffL = offsets.CapeAnchorLeft + spacer
local anchorOffC = offsets.CapeAnchorCenter + spacer
local anchorOffR = offsets.CapeAnchorRight + spacer
local headCapOff = offsets.Head + Vector3.new(0, 0.135, -0.026)
local bikeCapA = Vector3.new(0, 0.95, 0.2)
local bikeCapB = Vector3.new(0, 0.95, 0.54)
local upVec = Vector3.yAxis
local breezeX, breezeY, breezeZ = wind.breeze[1], wind.breeze[2], wind.breeze[3]
local breezeSpX, breezeSpY, breezeSpZ = wind.breezePerSpeed[1], wind.breezePerSpeed[2], wind.breezePerSpeed[3]
local skinHalf = wind.skin * 0.5

function Cape.new(parent, simple)
	local cloth = if simple then nil else CapeCloth.new()
	local cols, rows = if cloth then cloth.cols else 7, if cloth then cloth.rows else 10
	local total = cols * rows
	local m = Mesh.editable()
	local verts, uv, colors = table.create(total), table.create(total), table.create(total)
	for j = 0, rows - 1 do
		local v = j / (rows - 1)
		for i = 0, cols - 1 do
			local u = i / (cols - 1)
			local k = j * cols + i + 1
			verts[k] = m:AddVertex(Vector3.new((u - 0.5) * 0.94, -v, v))
			uv[k] = m:AddUV(atlas(u, v, 0))
			colors[k] = m:AddColor(Color3.new(1, 1, 1), 1)
			if i > 0 and j > 0 then
				panel(m, verts, uv, colors, k - cols - 1, k - 1, k)
				panel(m, verts, uv, colors, k - cols - 1, k, k - cols)
			end
		end
	end
	local part, packed = Mesh.animated(m, "Damask")
	part.TextureContent = fabric()
	part.Parent = parent

	local stitchOff = table.create(cols)
	for i = 1, cols do
		local x = (2 * (i - 1) / (cols - 1) - 1) * 0.129
		stitchOff[i] = offsets.CapeAnchorCenter + Vector3.new(x, 0, 0.006)
	end

	return setmetatable({
		mesh = packed,
		part = part,
		cloth = cloth,
		verts = verts,
		uv = uv,
		tile = 0,
		colors = colors,
		cols = cols,
		rows = rows,
		points = table.create(total, Vector3.zero),
		lastShade = table.create(total, -1),
		stitchOff = stitchOff,
		timer = 0,
		drive = {
			wind = Vector3.zero,
			vel = Vector3.zero,
			frameVel = Vector3.zero,
			al = Vector3.zero,
			ac = Vector3.zero,
			ar = Vector3.zero,
			right = Vector3.xAxis,
			up = Vector3.yAxis,
			back = Vector3.zAxis,
			torsoA = Vector3.zero,
			torsoB = Vector3.zero,
			torsoR = 0.16,
			backs = if simple then {} else dorsalFields(),
			capA = table.create(4, Vector3.zero),
			capB = table.create(4, Vector3.zero),
			capR = { 0.15, 0.055, 0.055, 0.075 },
			capsuleCount = 4,
			elPos = Vector3.zero,
			elAx = Vector3.xAxis,
			elAy = Vector3.yAxis,
			elAz = Vector3.zAxis,
			elRx = 0.07,
			elRy = 0.37,
			elRz = 0.37,
			ellipsoidCount = 1,
			updraft = 0,
			still = 0,
			chargeLeft = 1,
			glide = 0,
			time = 0,
			groundY = 0,
			speed = 0,
			tuck = 0,
			grind = 0,
		},
	}, Cape)
end

local function outside(f, cf, anchor)
	local p = cf:PointToObjectSpace(anchor)
	local invCell = 1 / f.cell
	local x, y = (p.X - f.x0) * invCell, (p.Y - f.y0) * invCell
	if x < -1 or x > f.nx or y < -1 or y > f.ny then return anchor end
	local i = math.clamp(math.round(y), 0, f.ny - 1) * f.nx + math.clamp(math.round(x), 0, f.nx - 1)
	local push = f.z[i] + skinHalf - p.Z
	if push > 0 then return anchor + cf.ZVector * push end
	return anchor
end

function Cape:update(s, root, rig, dt, reset)
	local world = Vector3.new(s.x, s.y, s.z)
	root -= world
	local body = root * rig.Torso
	local al, ac, ar = body * anchorOffL, body * anchorOffC, body * anchorOffR
	local d = self.drive
	local backs = d.backs
	for i = 1, #backs do
		local f = backs[i]
		local cf = root * rig[f.name]
		f.o, f.ax, f.ay, f.az = cf.Position, cf.XVector, cf.YVector, cf.ZVector
		al = outside(f, cf, al)
		ac = outside(f, cf, ac)
		ar = outside(f, cf, ar)
	end
	self.part.CFrame = CFrame.new((ac + world) * Units.studs)
	-- A hitch must slow the moving cloth frame by exactly as much as the
	-- solver. Otherwise the collar advances further than the hem can follow.
	local elapsed = math.min(dt, 4 * tickLength)
	if reset then
		self.timer, self.skipped, d.time = 0, 0, 0
	end
	self.timer += elapsed
	d.time = self.clock or (d.time + elapsed)
	if not reset and self.timer < tickLength then
		self.skipped = (self.skipped or 0) + elapsed
		return
	end
	local skipped = self.skipped or 0
	self.skipped = 0
	local cloth = self.cloth
	local cols, rows, points = self.cols, self.rows, self.points
	local total = cols * rows
	if cloth then
		d.al, d.ac, d.ar = al, ac, ar
		local sh, ch = math.sin(s.heading), math.cos(s.heading)
		d.right = Vector3.new(ch, 0, -sh)
		d.up = upVec
		d.back = Vector3.new(sh, 0, ch)
		local gust = (1 + 0.22 * math.sin(d.time * 0.7) + 0.12 * math.sin(d.time * 1.9 + 1.3))
			* (if d.still > 0 then wind.breezeStill else 1)
		local sp = s.speed
		d.wind = Vector3.new(
			(breezeX + breezeSpX * sp) * gust,
			(breezeY + breezeSpY * sp) * gust,
			(breezeZ + breezeSpZ * sp) * gust
		)
		local vel = Vector3.new(s.vx, s.vy, s.vz)
		d.vel = vel
		local headCF = root * rig.Head
		d.torsoA = root * rig.Pelvis * offsets.Pelvis
		d.torsoB = headCF * offsets.Head
		d.groundY, d.speed, d.tuck, d.grind = (self.surface or s.y) - s.y, sp, s.tuck, s.grind
		local head = headCF * headCapOff
		local capA, capB = d.capA, d.capB
		capA[1], capB[1] = head, head
		capA[2], capB[2] = body * offsets.UpperArmL, root * rig.ForearmL * offsets.ForearmL
		capA[3], capB[3] = body * offsets.UpperArmR, root * rig.ForearmR * offsets.ForearmR
		local bike = root * rig.FrameGroup
		capA[4], capB[4] = bike * bikeCapA, bike * bikeCapB
		d.elPos = root * rig.RearWheel * offsets.RearWheel
		d.elAx, d.elAy, d.elAz = bike.XVector, bike.YVector, bike.ZVector
		if reset or not self.lastX then
			cloth:reset(d)
		else
			-- Subtract bike travel from positions, never from velocities.
			-- A diving bike leaves the hem up, and a landing carries it down.
			local scale = if dt > elapsed then (elapsed + skipped) / (dt + skipped) else 1
			local travel = Vector3.new(self.lastX - s.x, self.lastY - s.y, self.lastZ - s.z)
			cloth:rebase(travel * scale, d.time, self.timer)
		end
		self.lastX, self.lastY, self.lastZ = s.x, s.y, s.z
		while self.timer >= tickLength do
			cloth:step(d, tickLength)
			self.timer -= tickLength
		end
		-- Measure from the actual pinned collar of the last fixed step.
		local origin = cloth.anchorPrev[2]
		local pos = cloth.pos
		for i = 1, total do
			points[i] = pos[i] - origin
		end
	else
		self.timer = 0
		local up, back = root.UpVector, -root.LookVector
		local bodyRight = body.RightVector
		local stretch = math.clamp(s.speed / 18, 0, 1)
		local invRows = 1 / (rows - 1)
		local invCols = 1 / (cols - 1)
		local t = d.time
		for j = 0, rows - 1 do
			local v = j * invRows
			local sway = 0.095 * math.sin(t * 7 - v * 5) * v
			local wave = 0.07 * math.sin(t * 11 - v * 8) * v
			local w = 0.26 + 0.59 * v ^ 0.75
			local baseBack = back * (v * (0.6 + 0.42 * stretch))
			local baseUp = v * (-0.74 + 0.43 * stretch) + wave
			local rowBase = j * cols
			for i = 0, cols - 1 do
				local x = (i * invCols - 0.5) * w
				points[rowBase + i + 1] = bodyRight * (x + sway - 0.14 * v)
					+ baseBack
					+ up * (baseUp + 0.024 * math.sin(17 * x))
			end
		end
	end
	-- The physical constraints have skin clearance. Sew the visible top
	-- edge directly to the jersey, including when the rider folds forward.
	local stitchOff = self.stitchOff
	for i = 1, cols do
		local stitch = body * stitchOff[i] - ac
		local delta = stitch - points[i]
		points[i] = stitch
		points[i + cols] += delta * 0.48
	end
	-- The last centimetre of silk moves below the resolution of the
	-- simulation. Use CapeView's two waves, following the actual fold.
	if cloth then
		local wave = cut.hemWave * (0.25 + 0.75 * cloth.energy)
		local t, tau = d.time, math.pi * 2
		for r = math.ceil((rows - 1) * 0.6), rows - 1 do
			local amp = ((r / (rows - 1) - 0.6) / 0.4) ^ 2 * wave
			for c = 1, cols do
				local i = r * cols + c
				local u = (c - 1) / (cols - 1)
				local a = points[if c < cols then i + 1 else i] - points[if c > 1 then i - 1 else i]
				local b = points[if r < rows - 1 then i + cols else i] - points[i - cols]
				local n = vector.cross(b, a)
				local k = amp
					* (
						math.sin(tau * (u * 3.1 - t * 2.3) + r * 0.63)
						+ 0.5 * math.sin(tau * (u * 5.3 + t * 3.1) - r * 0.99)
					)
				points[i] += n * (k / math.max(1e-6, vector.magnitude(n)))
			end
		end
	end
	self:paint(world + ac)
end

function Cape:paint(origin)
	local m, points, cols, rows = self.mesh, self.points, self.cols, self.rows
	local verts, colors, lastShade = self.verts, self.colors, self.lastShade
	local lane = self.lane or 0
	local lightBand = stride * math.clamp(math.round(lane * 16), 0, 16)
	local tile = math.clamp(math.round(lane * 3), 0, 3)
	if self.tile ~= tile then
		self.tile = tile
		for k, id in self.uv do
			m:SetUV(id, atlas((k - 1) % cols / (cols - 1), math.floor((k - 1) / cols) / (rows - 1), tile))
		end
	end
	local toEye = workspace.CurrentCamera.CFrame.Position / Units.studs - origin
	for r = 0, rows - 1 do
		local base = r * cols
		local hasUp = r > 0
		local hasDn = r < rows - 1
		for c = 1, cols do
			local i = base + c
			local p = points[i]
			m:SetPosition(verts[i], p)
			-- CapeView measures a trough from its four neighbours, in
			-- units of local stitch spacing. Use the same coarse cell here.
			local l = if c > 1 then points[i - 1] - p else vector.zero
			local h = if c < cols then points[i + 1] - p else vector.zero
			local u = if hasUp then points[i - cols] - p else vector.zero
			local v = if hasDn then points[i + cols] - p else vector.zero
			local n = vector.cross(v - u, h - l)
			local side = if vector.dot(n, toEye - p) < 0 then -1 else 1
			n *= side / math.max(0.0001, vector.magnitude(n))
			local span = vector.magnitude(l) + vector.magnitude(h) + vector.magnitude(u) + vector.magnitude(v)
			local cavity = vector.dot(n, l + h + u + v) * 3.2 / math.max(0.0001, span)
			local shape = math.clamp(2 + math.round(cavity * 2), 0, 4)
			local sunIndex = math.clamp(math.floor(32 + vector.dot(n, sun) * 31.5), 0, levels - 1)
			local idx = lightBand + shape * levels + sunIndex
			if idx ~= lastShade[i] then
				lastShade[i] = idx
				m:SetColor(colors[i], shadeLUT[idx])
			end
		end
	end
end

function Cape:destroy()
	self.part:Destroy()
	self.mesh:Destroy()
end

return Cape
