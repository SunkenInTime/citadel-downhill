--!native
--!optimize 2
-- Solve the web cloth in a frame that follows the bike. The solver keeps
-- world axes and air speed, even if a long frame skips some simulation time.
local Units = require(script.Parent.Units)
local Finish = require(script.Parent.Finish)
local E = game:GetService("ReplicatedStorage").Engine
local wind = require(E.config.tuning).CAPE_SIM
local cut = require(E.sim.cape.ClothSim).CAPE_CLOTH
local tickLength = 1 / 120
local CapeCloth = require(script.Parent.CapeCloth)
local Mesh = require(script.Parent.Mesh)
local Cape = {}
Cape.__index = Cape

-- The flat cut uses the web twill, the corded hem and the damask crest.
-- Wool leaves the vertex dye visible. Gold thread takes its own colour
-- and a much narrower highlight on the same deforming mesh.
local clothFinish = {
	id = "Damask",
	roughness = 0.91,
	transmission = Color3.fromRGB(255, 147, 99),
	overlay = { id = "Twill", size = 768 },
	normal = { id = "TwillRelief", size = 768 },
	gloss = { id = "TwillRoughness", size = 768 },
}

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
		if not heights[i] then
			heights[i] = require(E.Compat).dense(field.z)
		end
		f.z = heights[i]
		fields[i] = f
	end
	return fields
end

-- The signed light term separates a glowing backlit fold from a deep
-- trough. The material takes care of the small threads over that dye.
local look = require(E.config.look)
local dye = look.CAPE
local sun = Vector3.new(unpack(look.SUN_DIR))
local function smooth(a, b, x)
	local t = math.clamp((x - a) / (b - a), 0, 1)
	return t * t * (3 - 2 * t)
end
local function color(hex) return Color3.fromRGB(bit32.rshift(hex, 16), bit32.extract(hex, 8, 8), bit32.band(hex, 255)) end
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
				local light = (0.96 + dot * 0.09 + crest * 0.06 - trough * 0.14) * occluded
				local lane = color(dye.laneTint)
				shadeLUT[stride * band + levels * shape + i] = Color3.new(
					math.min(1, c.R * 1.04 * vis + lane.R * light),
					c.G * 0.91 * vis + lane.G * light,
					c.B * 0.98 * vis + lane.B * light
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
	local sub = if simple then 1 else 3
	local width, height = (cols - 1) * sub + 1, (rows - 1) * sub + 1
	local total = width * height
	local m = Mesh.editable()
	local verts, uv, colors = table.create(total), table.create(total), table.create(total)
	for j = 0, height - 1 do
		local v = j / (height - 1)
		for i = 0, width - 1 do
			local u = i / (width - 1)
			local k = j * width + i + 1
			verts[k] = m:AddVertex(Vector3.new((u - 0.5) * 0.94, -v, v))
			uv[k] = m:AddUV(Vector2.new((8 + u * 752) / 768, (8 + v * 752) / 768))
			colors[k] = m:AddColor(Color3.new(1, 1, 1), 1)
			if i > 0 and j > 0 then
				panel(m, verts, uv, colors, k - width - 1, k - 1, k)
				panel(m, verts, uv, colors, k - width - 1, k, k - width)
			end
		end
	end
	local part, packed = Mesh.animated(m, "Damask")
	local finish = Finish.template(clothFinish)
	local skin = if finish then finish:Clone() else nil
	if skin then
		skin.Parent = part
	end
	part.CastShadow = not simple
	part.Parent = parent

	local seam = table.create(cols)
	for i = 1, cols do
		local anchors = {}
		local j = 1 + math.round((i - 1) / (cols - 1) * (#Mesh.collar - 1))
		for _, bind in Mesh.collar[j] do
			-- A three millimetre tuck hides the edge between the stitches.
			table.insert(anchors, {
				joint = bind[1],
				point = Vector3.new(bind[2], bind[3], bind[4] - 0.003),
				weight = bind[5],
			})
		end
		seam[i] = anchors
	end
	return setmetatable({
		mesh = packed,
		part = part,
		cloth = cloth,
		verts = verts,
		skin = skin,
		width = width,
		height = height,
		sub = sub,
		fine = if simple then nil else table.create(total, Vector3.zero),
		cross = if simple then nil else table.create(width * rows, Vector3.zero),
		colors = colors,
		cols = cols,
		rows = rows,
		points = table.create(cols * rows, Vector3.zero),
		tints = table.create(total),
		seam = seam,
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
	if x < -1 or x > f.nx or y < -1 or y > f.ny then
		return anchor
	end
	local i = math.clamp(math.round(y), 0, f.ny - 1) * f.nx + math.clamp(math.round(x), 0, f.nx - 1)
	local push = f.z[i] + skinHalf - p.Z
	if push > 0 then
		return anchor + cf.ZVector * push
	end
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
		f.frame = cf
		f.o, f.ax, f.ay, f.az = cf.Position, cf.XVector, cf.YVector, cf.ZVector
		al = outside(f, cf, al)
		ac = outside(f, cf, ac)
		ar = outside(f, cf, ar)
	end
	self.origin = ac + world
	self.part.CFrame = CFrame.new(self.origin * Units.studs)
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
		local seat = root * rig.Saddle
		capA[4], capB[4] = seat * bikeCapA, seat * bikeCapB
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
	-- The conservative collider keeps loose cloth out of the rider. It
	-- cannot locate the sewn edge. Follow the jersey's actual skinned
	-- triangle at each stitch and ease the first folds into the solver.
	for i, anchors in self.seam do
		local stitch = Vector3.zero
		for _, a in anchors do
			stitch += (rig[a.joint] * a.point) * a.weight
		end
		stitch = root * stitch - ac
		local delta = stitch - points[i]
		points[i] = stitch
		points[i + cols] += delta * 0.61
		points[i + 2 * cols] += delta * 0.23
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

-- CapeView subdivides each simulated cell in thirds. These are its
-- Catmull-Rom weights at 1/3 and 2/3 with clamped end samples. Run the
-- two one-dimensional passes into persistent arrays before uploading.
local function refine(points, out, count, first, dest, delta, strideOut)
	local a, b = points[first], points[first]
	for i = 1, count - 1 do
		local c = points[first + i * delta]
		local d = points[first + math.min(count - 1, i + 1) * delta]
		out[dest] = b
		out[dest + strideOut] = (b * 21 + c * 9 - a * 2 - d) * (1 / 27)
		out[dest + strideOut * 2] = (c * 21 + b * 9 - d * 2 - a) * (1 / 27)
		dest += strideOut * 3
		a, b = b, c
	end
	out[dest] = b
end

function Cape:paint(origin)
	local m, points, cols, rows = self.mesh, self.points, self.width, self.height
	if self.fine then
		local cross = self.cross
		for j = 0, self.rows - 1 do
			refine(points, cross, self.cols, j * self.cols + 1, j * cols + 1, 1, 1)
		end
		points = self.fine
		for i = 1, cols do
			refine(cross, points, self.rows, i, i, cols, cols)
		end
	end
	m:BatchSetValues(self.verts, points)
	local tints = self.tints
	local lane = self.lane or 0
	local lightBand = stride * math.clamp(math.round(lane * 16), 0, 16)
	if self.skin and self.band ~= lightBand then
		self.skin.Color = Color3.new(1 - lane * 0.09, 1 - lane * 0.13, 1 - lane * 0.19)
		-- The coloured light coming through the thin silk is strongest
		-- out in the sun and vanishes under the wall.
		self.skin.EmissiveStrength = dye.transGain * (1 - lane)
		self.band = lightBand
	end
	local curve = 3.2 * self.sub
	local toEye = workspace.CurrentCamera.CFrame.Position / Units.studs - origin
	for r = 0, rows - 1 do
		local base = r * cols
		local hasUp = r > 0
		local hasDn = r < rows - 1
		for c = 1, cols do
			local i = base + c
			local p = points[i]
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
			local cavity = vector.dot(n, l + h + u + v) * curve / math.max(0.0001, span)
			local shape = math.clamp(2 + math.round(cavity * 2), 0, 4)
			local sunIndex = math.clamp(math.floor(32 + vector.dot(n, sun) * 31.5), 0, levels - 1)
			local idx = lightBand + shape * levels + sunIndex
			tints[i] = shadeLUT[idx]
		end
	end
	m:BatchSetValues(self.colors, tints)
end

function Cape:destroy()
	self.part:Destroy()
	self.mesh:Destroy()
end

return Cape
