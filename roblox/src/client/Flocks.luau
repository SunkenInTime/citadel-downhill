--!native
--!optimize 2
-- Birds.ts supplies every roost, flight trajectory and wing beat. Keep
-- both wing surfaces, the articulated wrists and the keel on every bird.
local Units = require(script.Parent.Units)
local E = game:GetService("ReplicatedStorage").Engine
local new = require(E.lualib_bundle).__TS__New
local birds = require(E.render.objects.Birds)
local heights = require(E.world.types)
local cfg = require(E.config.look).CITADEL_PLACEMENT
local Mesh = require(script.Parent.Mesh)
local Flocks = {}
Flocks.__index = Flocks
local count = 300
local sun = Vector3.new(unpack(require(E.config.look).SUN_DIR)).Unit
local palette = birds.LOOK
local function pigment(hex) return Color3.fromRGB(bit32.rshift(hex, 16), bit32.extract(hex, 8, 8), bit32.band(hex, 255)) end
local shade, lit = pigment(palette.upperShade), pigment(palette.upperLit)
local under, tip = pigment(palette.under), pigment(palette.underTip)
local shape = birds:swallowGeometry()

local batchSize = 50
local function geometry()
	local points, indices, byPoint = {}, {}, {}
	for i = 1, #shape.pos, 3 do
		local p = Vector3.new(shape.pos[i], shape.pos[i + 1], shape.pos[i + 2])
		if not byPoint[p] then
			local wing = shape.part[i + 1]
			local arm = math.min(0.46, math.abs(p.X)) * wing
			local hand = math.max(0, math.abs(p.X) - 0.46) * wing
			table.insert(points, { p = p, rise = 0.32 * arm - 0.42 * hand, flap = arm * 0.9 + hand * 1.5 })
			byPoint[p] = #points
		end
		table.insert(indices, byPoint[p])
	end
	local nPts = #points
	local ptX, ptY, ptZ, ptFlap = table.create(nPts), table.create(nPts), table.create(nPts), table.create(nPts)
	for j = 1, nPts do
		local v = points[j]
		ptX[j] = v.p.X
		ptY[j] = v.p.Y + v.rise
		ptZ[j] = v.p.Z
		ptFlap[j] = v.flap
	end
	return points, indices, ptX, ptY, ptZ, ptFlap
end

local function batch(parent, points, indices)
	local nPts = #points
	-- Two windings share the same moving vertices. Tint the back of
	-- the wing separately so a banking bird reveals its lilac underside.
	local m, verts, colors = Mesh.editable(), table.create(batchSize * nPts), table.create(batchSize)
	local up = m:AddNormal(Vector3.yAxis)
	local normal = { up, up, up }
	for i = 1, batchSize do
		local ids, underside = {}, {}
		local top = m:AddColor(lit, 1)
		local t, shades = { top, top, top }, { top }
		local bySpan = {}
		for j = 1, nPts do
			local p = points[j].p
			ids[j] = m:AddVertex(p * 128)
			verts[(i - 1) * nPts + j] = ids[j]
			local span = math.min(1, math.abs(p.X) * 1.2)
			if not bySpan[span] then
				local id = m:AddColor(under:Lerp(tip, span), 1)
				bySpan[span] = id
				table.insert(shades, id)
			end
			underside[j] = bySpan[span]
		end
		for j = 1, #indices, 3 do
			local a, b, c = indices[j], indices[j + 1], indices[j + 2]
			local keel = shape.part[3 * j] == 1
			local front = m:AddTriangle(ids[a], ids[b], ids[c])
			local back = m:AddTriangle(ids[c], ids[b], ids[a])
			m:SetFaceColors(front, t)
			m:SetFaceColors(back, if keel then t else { underside[c], underside[b], underside[a] })
			m:SetFaceNormals(front, normal)
			m:SetFaceNormals(back, normal)
		end
		colors[i] = shades
	end
	local part, packed = Mesh.animated(m, "Swallows")
	part.DoubleSided = false
	part.Transparency = 0.01
	part.Parent = parent
	return {
		part = part,
		mesh = packed,
		verts = verts,
		colors = colors,
		positions = table.create(#verts, vector.zero),
		used = #verts,
	}
end

local function perches(course)
	local result = {}
	for _, item in course.placements do
		local name = item.asset
		if name ~= "gate" and name ~= "turretL" and name ~= "turretLB" then
			continue
		end
		local top = 0
		for _, part in Mesh.prepare(name) do
			top = math.max(top, part.center.Y + part.size.Y * 0.5)
		end
		table.insert(result, {
			x = item.x,
			y = item.y + item.sy * top,
			z = item.z,
			kind = if name == "gate" then "gate" else "turret",
		})
	end
	return result
end

function Flocks.new(parent)
	local points, indices, ptX, ptY, ptZ, ptFlap = geometry()
	local root = Instance.new("Folder")
	root.Name = "Alpine swallows"
	local batches = {}
	for i = 1, math.ceil(count / batchSize) do
		batches[i] = batch(root, points, indices)
	end
	root.Parent = parent
	return setmetatable({
		batches = batches,
		alpha = table.create(count, 1),
		warmth = table.create(count, -1),
		nPts = #points,
		ptX = ptX,
		ptY = ptY,
		ptZ = ptZ,
		ptFlap = ptFlap,
		root = root,
	}, Flocks)
end

function Flocks:reset(course, city)
	local flock = new(birds.Birds, count)
	local groups = {}
	local function add(x, y, z, r, n, s, dy)
		table.insert(groups, { x = x, y = y, z = z, r = r, count = n, scale = s, dy = dy })
	end
	local scale = cfg.scale
	add(city.x + 85 * scale, city.y + 300 * scale, city.z + 40 * scale, 70 * scale, 34, 5.5, 18)
	add(city.x + 20 * scale, city.y + 380 * scale, city.z + 30 * scale, 45 * scale, 18, 5, 14)
	for _, u in course.updrafts do
		add(u.x, u.y1 - 20, u.z, u.r, 10, 0.7, 5)
	end
	for z = -700, -2599, -380 do
		add(course:wallX(z) + 20, course:wallBase(z) + 45, z, 14, 4, 0.6, 6)
	end
	flock:setFlocks(groups)
	flock:setRoosts(function(_, k)
		local z = -k * birds.ROOST_STEP - 11
		if not course:wallAt(z) then
			return
		end
		local h = math.abs(math.sin(k * 12.9898) * 43758.5453) % 1
		local x, y = course:wallX(z), course:wallBase(z) + heights.MERLON_H
		if k % 3 == 2 then
			return {
				x = x + heights.CLIFF_X - heights.WALL_X - 3,
				y = y + 14 + h * 16,
				z = z,
				outX = -1,
				outZ = 0,
				count = 6 + math.round(h * 4),
				scale = 0.62,
			}
		end
		return { x = x + 0.4, y = y + 0.3, z = z, outX = -1, outZ = 0, count = 7 + math.round(h * 5), scale = 0.55 }
	end)
	flock:setGround(function(_, x, z) return course:heightAt(x, z, 1e9) end)
	for _, name in { "gate", "turretL", "turretLB" } do
		Mesh.prepare(name)
	end
	local last, pads
	flock:setPerches(function()
		if last ~= course.placements then
			last = course.placements
			pads = perches(course)
		end
		return pads
	end)
	self.flock = flock
end

local function writeBird(positions, base, nPts, ptX, ptY, ptZ, ptFlap, dx, dy, dz, dist, rx, ry, rz, s, beat)
	local k = math.min(1, 302 / math.max(0.1, dist))
	local radius = s * k
	-- YXZ Euler rotation matching CFrame.fromOrientation(rx, ry, rz)
	local cx, sx = math.cos(rx), math.sin(rx)
	local cy, sy = math.cos(ry), math.sin(ry)
	local cz, sz = math.cos(rz), math.sin(rz)
	local rVec = Vector3.new(cy * cz + sy * sx * sz, cx * sz, -sy * cz + cy * sx * sz) * radius
	local uVec = Vector3.new(-cy * sz + sy * sx * cz, cx * cz, sy * sz + cy * sx * cz) * radius
	local bVec = Vector3.new(sy * cx, -sx, cy * cx) * radius
	local bPos = Vector3.new(dx * k, dy * k, dz * k)
	for j = 1, nPts do
		positions[base + j] = bPos + rVec * ptX[j] + uVec * (ptY[j] + beat * ptFlap[j]) + bVec * ptZ[j]
	end
	local t = math.clamp((uVec:Dot(sun) / radius + 0.15) / 0.7, 0, 1)
	return math.round((0.25 + 0.75 * t * t * (3 - 2 * t)) * 63)
end

function Flocks:update(view, run, dt)
	local flock = self.flock
	local eye = view.CFrame.Position / Units.studs
	flock.eye:set(eye.X, eye.Y, eye.Z)
	flock.hasEye = true
	flock:update(run.t, dt, run.draw, run.s.speed)
	self:draw(view, flock.poses, flock.count)
end

function Flocks:draw(view, poses, total)
	local camCF = view.CFrame
	local eye = camCF.Position / Units.studs
	local eyeX, eyeY, eyeZ = eye.X, eye.Y, eye.Z
	local frame = CFrame.new(camCF.Position)

	local look = camCF.LookVector
	local right = camCF.RightVector
	local up = camCF.UpVector
	local lookX, lookY, lookZ = look.X, look.Y, look.Z
	local rightX, rightY, rightZ = right.X, right.Y, right.Z
	local upX, upY, upZ = up.X, up.Y, up.Z
	local vp = view.ViewportSize
	local tanV = math.tan(math.rad(view.FieldOfView * 0.5)) * 1.08
	local tanH = tanV * (vp.X / math.max(1, vp.Y))

	local batches = self.batches
	local nPts = self.nPts
	local ptX, ptY, ptZ, ptFlap = self.ptX, self.ptY, self.ptZ, self.ptFlap

	local visible = 0
	for i = total, 1, -1 do
		local pose = poses[i]
		local fade = pose[9]
		if fade <= 0.001 then
			continue
		end
		local dx, dy, dz = pose[1] - eyeX, pose[2] - eyeY, pose[3] - eyeZ
		local fwd = dx * lookX + dy * lookY + dz * lookZ
		if fwd <= 0.1 then
			continue
		end
		local s = pose[7]
		local side = dx * rightX + dy * rightY + dz * rightZ
		if math.abs(side) > fwd * tanH + s then
			continue
		end
		local vert = dx * upX + dy * upY + dz * upZ
		if math.abs(vert) > fwd * tanV + s then
			continue
		end

		local distance = math.sqrt(dx * dx + dy * dy + dz * dz)
		local group = batches[visible // batchSize + 1]
		local index = visible % batchSize
		local warmth = writeBird(
			group.positions,
			index * nPts,
			nPts,
			ptX,
			ptY,
			ptZ,
			ptFlap,
			dx,
			dy,
			dz,
			distance,
			pose[4],
			pose[5],
			pose[6],
			s,
			pose[8]
		)
		visible += 1
		local m, colors = group.mesh, group.colors[index + 1]
		if self.warmth[visible] ~= warmth then
			self.warmth[visible] = warmth
			m:SetColor(colors[1], shade:Lerp(lit, warmth / 63))
		end
		-- Preserve the source's minimum apparent wingspan as birds
		-- enter a thermal or leave the flock. Fade coverage, never size.
		if self.alpha[visible] ~= fade then
			self.alpha[visible] = fade
			for _, id in colors do
				m:SetColorAlpha(id, fade)
			end
		end
	end

	-- Changing just one vertex makes Studio rebuild the whole moving
	-- mesh. Fill consecutive batches and clear retired wings once so the
	-- unused capacity costs nothing on subsequent frames.
	for i, group in batches do
		local used = math.clamp(visible - (i - 1) * batchSize, 0, batchSize) * nPts
		if used > 0 or group.used > 0 then
			local positions = group.positions
			for j = used + 1, group.used do
				positions[j] = vector.zero
			end
			group.part.CFrame = frame
			group.mesh:BatchSetValues(group.verts, positions)
			group.used = used
		end
	end
end

return Flocks
