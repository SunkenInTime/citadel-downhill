--!native
--!optimize 2
local Blades = require(script.Parent.Blades)
local MeadowMesh = require(script.Parent.MeadowMesh)
local Terrain = require(script.Parent.Terrain)
local Meadow = {}
Meadow.__index = Meadow

local white = Color3.new(1, 1, 1)
local coolShade = Color3.fromRGB(72, 159, 235)
local flowerShade = Color3.fromRGB(142, 158, 255)
local flowerBase = Color3.fromRGB(190, 201, 219)
local under = Color3.fromRGB(64, 102, 124)
local nearTint = Color3.fromRGB(96, 136, 142)
local KINDS = { "near", "middle", "flower", "buttercup", "far" }
local INV255 = 1 / 255

local function hash(x, z)
	return math.floor(x) * 1048576 + math.floor(z)
end

-- Direct buffer reads matching Heightfield:heightAt / mapAt without metatable __index.
local function fastHeightAt(hf, hData, x, z)
	local nx, nz, cell = hf.nx, hf.nz, hf.cell
	local fc = (x - hf.x0) / cell
	local fr = (hf.z0 - z) / cell
	local rowLo, rowHi = hf.rowLo, hf.rowHi - 1.001
	if fr < rowLo then fr = rowLo elseif fr > rowHi then fr = rowHi end
	local extra = 0
	local maxC = nx - 1.001
	if fc < 0 then
		extra = fc * cell * 0.035
		fc = 0
	elseif fc > maxC then
		fc = maxC
	end
	local c = math.floor(fc)
	local r = math.floor(fr)
	local u, v = fc - c, fr - r
	local pr0 = (r % nz + nz) % nz
	local pr1 = ((r + 1) % nz + nz) % nz
	local c0 = if c < 0 then 0 elseif c >= nx then nx - 1 else c
	local c1 = if c + 1 < 0 then 0 elseif c + 1 >= nx then nx - 1 else c + 1
	local h00 = buffer.readf32(hData, (pr0 * nx + c0) * 4)
	local h10 = buffer.readf32(hData, (pr0 * nx + c1) * 4)
	local h01 = buffer.readf32(hData, (pr1 * nx + c0) * 4)
	local h11 = buffer.readf32(hData, (pr1 * nx + c1) * 4)
	local hh = if u >= v then h00 + u * (h10 - h00) + v * (h11 - h10) else h00 + v * (h01 - h00) + u * (h11 - h01)
	return hh + extra
end

local function fastMapAt(hf, mapData, x, z, ch)
	local nx, nz, cell = hf.nx, hf.nz, hf.cell
	local c = math.floor((x - hf.x0) / cell + 0.5)
	local fr = (hf.z0 - z) / cell
	local rowLo, rowHi = hf.rowLo, hf.rowHi - 1.001
	if fr < rowLo then fr = rowLo elseif fr > rowHi then fr = rowHi end
	local r = math.floor(fr + 0.5)
	local pr = (r % nz + nz) % nz
	local cc = if c < 0 then 0 elseif c >= nx then nx - 1 else c
	return buffer.readu8(mapData, (pr * nx + cc) * 4 + ch) * INV255
end

local function blooms(x, z)
	local puff = math.noise(x / 9.1, z / 8.2, 1.2) * 0.66 + math.noise(x / 3.9, z / 4.2, 2.7) * 0.34
	return math.clamp(0.58 + puff * 1.93, 0, 1)
end

function Meadow.new(parent, course)
	local active = {}
	local stamps = {}
	for _, kind in KINDS do
		active[kind] = {}
		stamps[kind] = {}
	end
	local self = setmetatable({
		course = course, parent = parent,
		active = active, stamps = stamps, stamp = 0,
		animList = {},
		pools = { other = {} },
		track = {}, trackMinZ = math.huge, trackMaxZ = -math.huge, hasTrack = false,
		todoKind = {}, todoHash = {}, todoX = {}, todoZ = {},
		last = Vector3.one * 1e6, gaze = Vector3.zero,
		nextWind = 0, nextClean = 0, windTick = 0,
	}, Meadow)

	-- Fixed skinned buffers with 8x8m flower patches and 16x16m far grass patches.
	-- Cuts total skinned MeshParts in Workspace from 320 -> 128 while covering
	-- worst-case demand across all headings and aspect ratios up to 32:9.
	local counts = { near = 31, middle = 30, flower = 16, other = 16, buttercup = 10, far = 25 }
	for pool, count in counts do
		local template
		if pool == "near" or pool == "middle" then
			template = Blades.template(pool, 1)
		elseif pool == "other" then
			template = MeadowMesh.template("flower", 2)
		else
			template = MeadowMesh.template(pool, 1)
		end
		local list = table.create(count)
		self.pools[pool] = list
		local animated = pool ~= "far"
		for idx = 1, count do
			local item = template:Clone()
			item.CFrame = CFrame.new(0, -180, 0)
			item.Parent = parent
			local children = item:GetChildren()
			local nBones = #children
			local bones = table.create(nBones)
			local bx = table.create(nBones)
			local bz = table.create(nBones)
			for i = 1, nBones do
				local b = children[i]
				bones[i] = b
				local pos = b.CFrame.Position
				bx[i], bz[i] = pos.X, pos.Z
			end
			local entry = {
				part = item, pool = pool, kind = "",
				bones = bones, bx = bx, bz = bz, boneCount = nBones,
				ax = if animated then table.create(nBones, 0) else nil,
				ay = if animated then table.create(nBones, 0) else nil,
				az = if animated then table.create(nBones, 0) else nil,
				phase = if animated then table.create(nBones, 0) else nil,
				noise = if animated then table.create(nBones, 0) else nil,
				fadeAmp = if animated then table.create(nBones, 0) else nil,
				rkey = if animated then table.create(nBones, 0) else nil,
				flipped = false,
				parity = idx % 2,
				x = 0, z = 0, tint = white, lastShade = 0,
				animIndex = 0,
			}
			table.insert(list, entry)
		end
	end
	return self
end

local function place(self, kind, x, z)
	local field = self.course.hf
	local hData, mapData = field.h.data, field.map.data
	if kind == "far" then
		-- 16x16m tile: keep if center or any quadrant has grass crop
		if fastMapAt(field, mapData, x, z, 0) < 0.12
			and fastMapAt(field, mapData, x - 4, z - 4, 0) < 0.12
			and fastMapAt(field, mapData, x + 4, z - 4, 0) < 0.12
			and fastMapAt(field, mapData, x - 4, z + 4, 0) < 0.12
			and fastMapAt(field, mapData, x + 4, z + 4, 0) < 0.12 then
			return false
		end
	else
		local crop = fastMapAt(field, mapData, x, z, 0)
		if crop < 0.12 then return false end
	end

	local flower = kind == "flower" or kind == "buttercup"
	local random = math.noise(x * 0.069, z * 0.073, 0.5)
	local variant = if kind == "flower" and random > 0 then 2 else 1
	local pool = if variant == 2 then "other" else kind
	local entry = table.remove(self.pools[pool])
	if not entry and flower then
		pool = if pool == "other" then "flower" else "other"
		entry = table.remove(self.pools[pool])
	end
	if not entry then return nil end

	local flipped = (not flower) and (math.floor(random * 50) % 2 == 1)
	local shade, value = Terrain.light(field, x, z, self.course:wallX(z))
	local tint = if flower then flowerBase:Lerp(white, value):Lerp(flowerShade, shade)
		else under:Lerp(white, value):Lerp(coolShade, shade)

	local isFar = kind == "far"
	local isMiddle = kind == "middle"
	local flowerCh = if kind == "flower" then 1 else 2
	local bones, bx, bz, nBones = entry.bones, entry.bx, entry.bz, entry.boneCount
	local axArr, ayArr, azArr = entry.ax, entry.ay, entry.az
	local phaseArr, noiseArr, fadeArr, keyArr = entry.phase, entry.noise, entry.fadeAmp, entry.rkey

	for i = 1, nBones do
		local lx, lz = bx[i], bz[i]
		local px = if flipped then x - lx else x + lx
		local pz = if flipped then z - lz else z + lz
		local h = fastHeightAt(field, hData, px, pz)
		local amount = fastMapAt(field, mapData, px, pz, 0)
		local _, tall = Terrain.stand(px, pz)
		local drop = (1 - amount) * 0.56 + (0.78 - tall) * 0.16
		local scatter = math.noise(px * 0.45, pz * 0.45, 0.187)
		if isFar then
			drop += 0.05 + scatter * 0.1
		elseif flower then
			local mass = fastMapAt(field, mapData, px, pz, flowerCh)
			drop += (1 - math.max(blooms(px, pz), math.min(1, mass * 1.75))) * 0.61 + math.max(0, scatter * 0.48)
		elseif isMiddle then
			drop -= 0.018
		end
		local ax = if flipped then x - 2 * lx else x
		local ay = h + 180 - drop
		local az = if flipped then z - 2 * lz else z
		if flipped then
			bones[i].Transform = CFrame.new(ax, ay, az, -1, 0, 0, 0, 1, 0, 0, 0, -1)
		else
			bones[i].Transform = CFrame.new(ax, ay, az)
		end
		if not isFar then
			local ns = 0.72 * pz - px
			axArr[i], ayArr[i], azArr[i] = ax, ay, az
			phaseArr[i] = 0.58 * px + 0.32 * pz
			noiseArr[i] = ns
			fadeArr[i] = 0.18 + 0.08 * math.sin(ns * 0.58)
			keyArr[i] = hash(math.round(px), math.round(pz))
		end
	end

	entry.part.Color = tint
	entry.kind = kind
	entry.pool = pool
	entry.flipped = flipped
	entry.x, entry.z = x, z
	entry.tint = tint
	entry.lastShade = 0
	if not isFar then
		local animList = self.animList
		local idx = #animList + 1
		animList[idx] = entry
		entry.animIndex = idx
	else
		entry.animIndex = 0
	end
	return entry
end

function Meadow:plan(view)
	local eye, direction = view.Position, view.LookVector
	if (eye - self.last).Magnitude < 2 and vector.dot(direction, self.gaze) > 0.98 then return end
	self.last, self.gaze = eye, direction
	local field = self.course.hf
	local mapData = field.map.data
	local stamp = self.stamp + 1
	self.stamp = stamp
	local active, stamps = self.active, self.stamps
	local todoKind, todoHash, todoX, todoZ = self.todoKind, self.todoHash, self.todoX, self.todoZ
	local nTodo = 0

	local actNear, stNear = active.near, stamps.near
	local actMid, stMid = active.middle, stamps.middle
	local actFlw, stFlw = active.flower, stamps.flower
	local actBut, stBut = active.buttercup, stamps.buttercup
	local actFar, stFar = active.far, stamps.far

	local eyeX, eyeZ = eye.X, eye.Z
	local dirX, dirZ = direction.X, direction.Z
	local cam = workspace.CurrentCamera
	local cosCone = 0.29
	if cam then
		local vp = cam.ViewportSize
		local tanH = math.tan(math.rad(cam.FieldOfView * 0.5)) * (vp.X / math.max(1, vp.Y))
		-- Dynamically match horizontal FOV with generous peripheral margin (wider on ultrawide).
		cosCone = math.clamp(1 / math.sqrt(1 + tanH * tanH) - 0.08, 0.29, 0.46)
	end

	-- Near (4x4m, <=13.8m), Middle (8x8m, <32m) and Flowers (8x8m, <32m)
	local x0, z0 = math.floor(eyeX / 8) * 8, math.floor(eyeZ / 8) * 8
	for j = -4, 4 do
		local z = z0 + 8 * j + 4
		local dz = z - eyeZ
		local dz2 = dz * dz
		local dzDir = dz * dirZ
		for i = -4, 4 do
			local x = x0 + 8 * i + 4
			local dx = x - eyeX
			local dist2 = dx * dx + dz2
			if dist2 >= 1024 then continue end -- 32^2
			local distance = math.sqrt(dist2)
			if dx * dirX + dzDir < distance * cosCone - 7 then continue end
			local h = hash(x, z)
			stMid[h] = stamp
			if actMid[h] == nil then
				nTodo += 1
				todoKind[nTodo], todoHash[nTodo], todoX[nTodo], todoZ[nTodo] = "middle", h, x, z
			end
			local wantFlower, wantButter = false, false
			for u = -2, 2, 4 do
				local xu = x + u
				local dxu = dx + u
				local dxu2 = dxu * dxu
				for v = -2, 2, 4 do
					local zv = z + v
					local d2 = dxu2 + (dz + v) ^ 2
					if d2 <= 190.44 then -- 13.8^2
						local hs = hash(xu, zv)
						stNear[hs] = stamp
						if actNear[hs] == nil then
							nTodo += 1
							todoKind[nTodo], todoHash[nTodo], todoX[nTodo], todoZ[nTodo] = "near", hs, xu, zv
						end
					end
					if not (wantFlower and wantButter) then
						local flowers = fastMapAt(field, mapData, xu, zv, 1)
						local bank = fastMapAt(field, mapData, xu, zv, 2)
						if flowers > 0.09 or bank > 0.48 or (d2 < 900 and blooms(xu, zv) > 0.5) then
							if bank > 0.67 and flowers < 0.08 then
								wantButter = true
							else
								wantFlower = true
							end
						end
					end
				end
			end
			if wantFlower then
				stFlw[h] = stamp
				if actFlw[h] == nil then
					nTodo += 1
					todoKind[nTodo], todoHash[nTodo], todoX[nTodo], todoZ[nTodo] = "flower", h, x, z
				end
			end
			if wantButter then
				stBut[h] = stamp
				if actBut[h] == nil then
					nTodo += 1
					todoKind[nTodo], todoHash[nTodo], todoX[nTodo], todoZ[nTodo] = "buttercup", h, x, z
				end
			end
		end
	end

	-- Far grass on 16x16m grid covering 32..62m annulus (with overlap to prevent seams)
	local fx0, fz0 = math.floor(eyeX / 16) * 16, math.floor(eyeZ / 16) * 16
	for j = -4, 4 do
		local z = fz0 + 16 * j + 8
		local dz = z - eyeZ
		local dz2 = dz * dz
		local dzDir = dz * dirZ
		for i = -4, 4 do
			local x = fx0 + 16 * i + 8
			local dx = x - eyeX
			local dist2 = dx * dx + dz2
			if dist2 < 784 or dist2 > 4356 then continue end -- 28^2 .. 66^2
			local distance = math.sqrt(dist2)
			if dx * dirX + dzDir < distance * cosCone - 12 then continue end
			local h = hash(x, z)
			stFar[h] = stamp
			if actFar[h] == nil then
				nTodo += 1
				todoKind[nTodo], todoHash[nTodo], todoX[nTodo], todoZ[nTodo] = "far", h, x, z
			end
		end
	end

	local animList = self.animList
	local pools = self.pools
	for _, kind in KINDS do
		local actMap, stMap = active[kind], stamps[kind]
		for h, patch in actMap do
			if stMap[h] ~= stamp then
				if patch then
					local bones = patch.bones
					for bi = 1, patch.boneCount do
						bones[bi].Transform = CFrame.identity
					end
					local ai = patch.animIndex
					if ai > 0 then
						local lastIdx = #animList
						if ai ~= lastIdx then
							local moved = animList[lastIdx]
							animList[ai] = moved
							moved.animIndex = ai
						end
						animList[lastIdx] = nil
						patch.animIndex = 0
					end
					table.insert(pools[patch.pool], patch)
				end
				actMap[h] = nil
			end
		end
	end

	for i = 1, nTodo do
		local kind = todoKind[i]
		active[kind][todoHash[i]] = place(self, kind, todoX[i], todoZ[i])
	end
end

function Meadow:land(s, t, force)
	local x0, z0 = math.floor(s.x), math.floor(s.z)
	local radius = 0.86 + force * 1.32
	local invR2 = 1 / (radius * radius)
	local track = self.track
	for x = x0 - 2, x0 + 3 do
		local dx2 = (x - s.x) ^ 2
		for z = z0 - 2, z0 + 3 do
			local k = 1 - (dx2 + (z - s.z) ^ 2) * invR2
			if k > 0 then
				local id = hash(x, z)
				local stamp = t + force * k * 3.2
				local prev = track[id]
				if not prev or stamp > prev then track[id] = stamp end
				if z < self.trackMinZ then self.trackMinZ = z end
				if z > self.trackMaxZ then self.trackMaxZ = z end
				self.hasTrack = true
			end
		end
	end
end

function Meadow:update(view, rider, t)
	self:plan(view)
	local track = self.track
	if rider.mode == "ground" and rider.speed > 1 then
		local x0, z0 = math.floor(rider.x), math.floor(rider.z)
		for x = x0, x0 + 1 do
			local dx2 = (rider.x - x) ^ 2
			for z = z0, z0 + 1 do
				local d2 = dx2 + (rider.z - z) ^ 2
				if d2 < 0.7225 then -- 0.85^2
					local d = math.sqrt(d2)
					local key = hash(x, z)
					local stamp = t + 2.4 * (1 - d)
					local prev = track[key]
					if not prev or stamp > prev then track[key] = stamp end
					if z < self.trackMinZ then self.trackMinZ = z end
					if z > self.trackMaxZ then self.trackMaxZ = z end
					self.hasTrack = true
				end
			end
		end
	end
	if t >= self.nextClean then
		self.nextClean = t + 1
		local any = false
		for key, stamp in track do
			if stamp < t then
				track[key] = nil
			else
				any = true
			end
		end
		self.hasTrack = any
		if not any then
			self.trackMinZ, self.trackMaxZ = math.huge, -math.huge
		end
	end
	if t < self.nextWind then return end
	self.nextWind = t + 1 / 35
	local tickParity = (self.windTick + 1) % 2
	self.windTick = tickParity

	local eye = view.Position
	local look = view.LookVector
	local right = view.RightVector
	local eyeX, eyeZ = eye.X, eye.Z
	local lookX, lookZ = look.X, look.Z
	local rightX, rightZ = right.X, right.Z
	local cam = workspace.CurrentCamera
	local tanH = 1.65
	if cam then
		local vp = cam.ViewportSize
		tanH = math.tan(math.rad(cam.FieldOfView * 0.5)) * (vp.X / math.max(1, vp.Y)) * 1.18
	end

	local tWave = t * 2.6
	local tFlut = t * 5.1
	local hasTrack = self.hasTrack
	local trMinZ, trMaxZ = self.trackMinZ - 5.5, self.trackMaxZ + 5.5
	local animList = self.animList

	for pi = 1, #animList do
		local patch = animList[pi]
		local dx, dz = patch.x - eyeX, patch.z - eyeZ
		local d2 = dx * dx + dz * dz
		if d2 > 1156 then continue end -- 34^2
		local kind = patch.kind
		local isNear = kind == "near"
		local halfDiag = if isNear then 3.5 else 6.2
		-- Frustum cull behind camera and outside horizontal FOV
		local fwd = dx * lookX + dz * lookZ
		if fwd < -halfDiag then continue end
		local side = dx * rightX + dz * rightZ
		if math.abs(side) > (if fwd > 0 then fwd * tanH else 0) + halfDiag then continue end

		local checkTrack = hasTrack and patch.z >= trMinZ and patch.z <= trMaxZ
		-- Beyond 16m with no active bike tracks, alternate even/odd wind ticks (~17.5 Hz, <0.35 px/step).
		if d2 > 256 and not checkTrack and patch.parity ~= tickParity then continue end

		local dist = math.sqrt(d2)
		if isNear or kind == "middle" then
			local shade = math.clamp((9 - dist) * 0.2, 0, 1)
			if math.abs(shade - patch.lastShade) > 0.002 then
				patch.lastShade = shade
				patch.part.Color = if shade == 0 then patch.tint else patch.tint:Lerp(nearTint, shade * 0.56)
			end
		end

		local fade = if isNear then math.clamp((dist - 9) * 0.25, 0, 1)
			else math.clamp((dist - 18) * (1 / 14), 0, 1)

		local bones = patch.bones
		local axArr, ayArr, azArr = patch.ax, patch.ay, patch.az
		local phaseArr, noiseArr, fadeArr, keyArr = patch.phase, patch.noise, patch.fadeAmp, patch.rkey
		local nBones = patch.boneCount

		if patch.flipped then
			for i = 1, nBones do
				local pushed = 0
				if checkTrack then
					local ts = track[keyArr[i]]
					if ts then
						pushed = math.clamp((ts - t) * 0.75, 0, 1)
					end
				end
				local wave = math.sin(tWave + phaseArr[i])
				local flutter = math.sin(tFlut + noiseArr[i])
				local rz = 0.13 + 0.11 * wave + 0.048 * flutter + pushed * 0.65
				local rx = 0.075 * flutter
				local cx, sx = math.cos(rx), math.sin(rx)
				local cz, sz = math.cos(rz), math.sin(rz)
				local dy = -0.21 * pushed - fadeArr[i] * fade
				bones[i].Transform = CFrame.new(
					axArr[i], ayArr[i] + dy, azArr[i],
					-cz, sz, 0,
					cx * sz, cx * cz, -sx,
					-sx * sz, -sx * cz, -cx
				)
			end
		else
			for i = 1, nBones do
				local pushed = 0
				if checkTrack then
					local ts = track[keyArr[i]]
					if ts then
						pushed = math.clamp((ts - t) * 0.75, 0, 1)
					end
				end
				local wave = math.sin(tWave + phaseArr[i])
				local flutter = math.sin(tFlut + noiseArr[i])
				local rz = 0.13 + 0.11 * wave + 0.048 * flutter + pushed * 0.65
				local rx = 0.075 * flutter
				local cx, sx = math.cos(rx), math.sin(rx)
				local cz, sz = math.cos(rz), math.sin(rz)
				local dy = -0.21 * pushed - fadeArr[i] * fade
				bones[i].Transform = CFrame.new(
					axArr[i], ayArr[i] + dy, azArr[i],
					cz, -sz, 0,
					cx * sz, cx * cz, -sx,
					sx * sz, sx * cz, cx
				)
			end
		end
	end
end

return Meadow
