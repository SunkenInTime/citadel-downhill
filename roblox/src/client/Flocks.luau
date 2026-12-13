--!native
--!optimize 2
-- Birds.ts supplies every roost, flight trajectory and wing beat. One mesh
-- carries all visible swallows, including the articulated wrists and keel.
local Units = require(script.Parent.Units)
local E = game:GetService("ReplicatedStorage").Engine
local new = require(E.lualib_bundle).__TS__New
local birds = require(E.render.objects.Birds)
local heights = require(E.world.types)
local cfg = require(E.config.look).CITADEL_PLACEMENT
local Mesh = require(script.Parent.Mesh)
local Flocks = {}
Flocks.__index = Flocks
local count = 96
local nearSlots = 44
local farSlots = count - nearSlots -- 52 slots reserved for distant circlers (>350m)
local shape = birds:swallowGeometry()

local function build()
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
	local m, batch = Mesh.editable(), table.create(count)
	for i = 1, count do
		local ids = table.create(nPts)
		for j = 1, nPts do
			ids[j] = m:AddVertex(points[j].p * 128)
		end
		local color = m:AddColor(Color3.fromHex("E9EDFF"), 1)
		local t = { color, color, color }
		for j = 1, #indices, 3 do
			local f = m:AddTriangle(ids[indices[j]], ids[indices[j + 1]], ids[indices[j + 2]])
			m:SetFaceColors(f, t)
		end
		batch[i] = ids
	end
	return m, batch, nPts, ptX, ptY, ptZ, ptFlap
end

local function perches(course)
	local result = {}
	for _, item in course.placements do
		local name = item.asset
		if name ~= "gate" and name ~= "turretL" and name ~= "turretLB" then continue end
		local top = 0
		for _, part in Mesh.prepare(name) do
			top = math.max(top, part.center.Y + part.size.Y * 0.5)
		end
		table.insert(
			result,
			{
				x = item.x,
				y = item.y + item.sy * top,
				z = item.z,
				kind = if name == "gate" then "gate" else "turret",
			}
		)
	end
	return result
end

function Flocks.new(parent)
	local mesh, batch, nPts, ptX, ptY, ptZ, ptFlap = build()
	local part, packed = Mesh.animated(mesh, "Alpine swallows")
	part.Parent = parent
	return setmetatable({
		mesh = packed,
		batch = batch,
		nPts = nPts,
		ptX = ptX,
		ptY = ptY,
		ptZ = ptZ,
		ptFlap = ptFlap,
		part = part,
		visNear = nearSlots,
		visFar = farSlots,
		elapsed = 0,
		tick = 0,
	}, Flocks)
end

function Flocks:reset(course, city)
	local flock = new(birds.Birds, 300)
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
		if not course:wallAt(z) then return end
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
	self.flock, self.elapsed, self.tick = flock, 0, 0
end

local function writeBird(m, verts, nPts, ptX, ptY, ptZ, ptFlap, dx, dy, dz, dist, rx, ry, rz, s, beat, fade)
	local k = math.min(1, 302 / math.max(0.1, dist))
	local radius = s * k * math.min(1, fade * 2)
	-- YXZ Euler rotation matching CFrame.fromOrientation(rx, ry, rz)
	local cx, sx = math.cos(rx), math.sin(rx)
	local cy, sy = math.cos(ry), math.sin(ry)
	local cz, sz = math.cos(rz), math.sin(rz)
	local rVec = Vector3.new(cy * cz + sy * sx * sz, cx * sz, -sy * cz + cy * sx * sz) * radius
	local uVec = Vector3.new(-cy * sz + sy * sx * cz, cx * cz, sy * sz + cy * sx * cz) * radius
	local bVec = Vector3.new(sy * cx, -sx, cy * cx) * radius
	local bPos = Vector3.new(dx * k, dy * k, dz * k)
	for j = 1, nPts do
		m:SetPosition(verts[j], bPos + rVec * ptX[j] + uVec * (ptY[j] + beat * ptFlap[j]) + bVec * ptZ[j])
	end
end

function Flocks:update(view, run, dt)
	self.elapsed += dt
	if not run.snap and self.elapsed < 1 / 36 then return end
	local flock = self.flock
	local camCF = view.CFrame
	local eye = camCF.Position / Units.studs
	local eyeX, eyeY, eyeZ = eye.X, eye.Y, eye.Z
	flock.eye:set(eyeX, eyeY, eyeZ)
	flock.hasEye = true
	flock:update(run.t, self.elapsed, run.draw, run.s.speed)
	self.elapsed = 0
	self.tick += 1
	local updateFar = run.snap or (self.tick % 2 == 1)

	local m = self.mesh
	self.part.CFrame = CFrame.new(camCF.Position)

	local look = camCF.LookVector
	local right = camCF.RightVector
	local up = camCF.UpVector
	local lookX, lookY, lookZ = look.X, look.Y, look.Z
	local rightX, rightY, rightZ = right.X, right.Y, right.Z
	local upX, upY, upZ = up.X, up.Y, up.Z
	local vp = view.ViewportSize
	local tanV = math.tan(math.rad(view.FieldOfView * 0.5)) * 1.08
	local tanH = tanV * (vp.X / math.max(1, vp.Y))

	local poses = flock.poses
	local batch = self.batch
	local nPts = self.nPts
	local ptX, ptY, ptZ, ptFlap = self.ptX, self.ptY, self.ptZ, self.ptFlap

	local nNear, nFar = 0, 0
	-- Near/mid birds (<=350m) update every flock tick (36 Hz); distant Citadel circlers
	-- (>350m, <0.2 px/step) update on alternating ticks (18 Hz) in dedicated slots.
	for i = flock.count, 1, -1 do
		local pose = poses[i]
		local fade = pose[9]
		if fade < 0.1 then continue end
		local dx, dy, dz = pose[1] - eyeX, pose[2] - eyeY, pose[3] - eyeZ
		local fwd = dx * lookX + dy * lookY + dz * lookZ
		if fwd <= 0.1 then continue end
		local s = pose[7]
		local side = dx * rightX + dy * rightY + dz * rightZ
		if math.abs(side) > fwd * tanH + s then continue end
		local vert = dx * upX + dy * upY + dz * upZ
		if math.abs(vert) > fwd * tanV + s then continue end

		local dist2 = dx * dx + dy * dy + dz * dz
		if dist2 <= 122500 then -- 350^2
			if nNear < nearSlots then
				nNear += 1
				writeBird(
					m,
					batch[nNear],
					nPts,
					ptX,
					ptY,
					ptZ,
					ptFlap,
					dx,
					dy,
					dz,
					math.sqrt(dist2),
					pose[4],
					pose[5],
					pose[6],
					s,
					pose[8],
					fade
				)
			end
		elseif updateFar and nFar < farSlots then
			nFar += 1
			writeBird(
				m,
				batch[nearSlots + nFar],
				nPts,
				ptX,
				ptY,
				ptZ,
				ptFlap,
				dx,
				dy,
				dz,
				math.sqrt(dist2),
				pose[4],
				pose[5],
				pose[6],
				s,
				pose[8],
				fade
			)
		end
		if nNear == nearSlots and (not updateFar or nFar == farSlots) then break end
	end

	for i = nNear + 1, self.visNear do
		local verts = batch[i]
		for j = 1, nPts do
			m:SetPosition(verts[j], Vector3.zero)
		end
	end
	self.visNear = nNear

	if updateFar then
		for i = nFar + 1, self.visFar do
			local verts = batch[nearSlots + i]
			for j = 1, nPts do
				m:SetPosition(verts[j], Vector3.zero)
			end
		end
		self.visFar = nFar
	end
end

return Flocks
