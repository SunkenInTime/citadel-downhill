--!native
--!optimize 2
local Units = require(script.Parent.Units)
local Undergrowth = require(script.Parent.Undergrowth)
local Furrow = require(script.Parent.Furrow)
local Light = require(script.Parent.MeadowLight)
local meadowLook = require(game.ReplicatedStorage.Engine.config.look).MEADOW
local wallThickness = require(game.ReplicatedStorage.Engine.world.types).WALL_THICK
local lensClear, lensFull = unpack(meadowLook.flowerLensClear)
local edgeDensity, coreDensity = unpack(meadowLook.heartDensity)
local Exposure = require(script.Parent.Exposure)
local Blades = require(script.Parent.Blades)
local Shutter = require(script.Parent.Shutter)
local Terrain = require(script.Parent.Terrain)
local Meadow = {}
Meadow.__index = Meadow

local white = Color3.new(1, 1, 1)
local outerLight = Color3.fromRGB(245, 239, 214)
local coolShade = Color3.fromRGB(88, 162, 255)
local flowerShade = Color3.fromRGB(142, 158, 255)
local flowerBase = Color3.fromRGB(223, 228, 246)
local KINDS = { "near", "middle", "flower", "buttercup", "far", "strokes" }
local Trail = require(script.Parent.TyreTrail)
local Field = require(script.Parent.Field)
local fastHeightAt, fastMapAt = Field.height, Field.map

local function hash(x, z) return math.floor(x) * 1048576 + math.floor(z) end

local function blooms(x, z)
	local puff = math.noise(x / 9.1, z / 8.2, 1.2) * 0.66 + math.noise(x / 3.9, z / 4.2, 2.7) * 0.34
	return math.clamp(0.58 + puff * 1.93, 0, 1)
end

-- Each skinned patch takes time to bind after entering Workspace. Keep
-- the rig for the session and let Roblox prepare the nearest blades first.
function Meadow.pool(parent)
	local model = Instance.new("Model")
	model.Name = "Meadow"
	model.Parent = parent
	local pools = {}
	-- Fixed skinned buffers with 8x8m flower patches and 16x16m far grass patches.
	-- Keep a little margin for diagonal approaches on a 32:9 display.
	-- A single bound around all the skins keeps rendering the spare
	-- patches below ground. Give each a fixed cell outside the course
	-- so the renderer can discard it independently. Only the bones
	-- travel, never the skinned parts or their transparency.
	local slot = 0
	local cell = 128 -- studs
	-- Keep the lowest layer at -448, above FallenPartsDestroyHeight.
	local columns, rows = 8, 6
	local counts = { near = 34, middle = 32, flower = 16, other = 16, buttercup = 10, far = 34, strokes = 32 }
	for _, pool in { "near", "middle", "flower", "other", "buttercup", "far", "strokes" } do
		local count = counts[pool]
		local template = if pool == "other" then Blades.template("flower", 2) else Blades.template(pool, 1)
		local list = table.create(count)
		pools[pool] = list
		local animated = pool ~= "far" and pool ~= "strokes"
		for idx = 1, count do
			local item = template:Clone()
			local origin = Vector3.new(
				slot % columns - (columns - 1) / 2,
				-0.5 - slot // (rows * columns),
				0.5 + slot // columns % rows
			) * cell
			slot += 1
			item.CFrame = CFrame.new(origin)
			item.Parent = model
			local children = item:GetChildren()
			local skin = item:FindFirstChildWhichIsA("SurfaceAppearance")
			local nBones = if animated then (#children - (if skin then 1 else 0)) / 2 else #children
			local bones = table.create(nBones)
			local sweep = if animated then table.create(nBones) else nil
			local bx = table.create(nBones)
			local bz = table.create(nBones)
			for i = 1, nBones do
				local b = if animated then item["Root" .. (i - 1)] else children[i]
				bones[i] = b
				if sweep then
					sweep[i] = item["SweepRoot" .. (i - 1)]
				end
				local pos = b.CFrame.Position / Units.studs
				bx[i], bz[i] = pos.X, pos.Z
			end
			local entry = {
				part = item,
				origin = origin,
				material = skin or item,
				pool = pool,
				kind = "",
				bones = bones,
				sweep = sweep,
				bx = bx,
				bz = bz,
				boneCount = nBones,
				ax = table.create(nBones, 0),
				ay = table.create(nBones, 0),
				az = table.create(nBones, 0),
				phase = if animated then table.create(nBones, 0) else nil,
				noise = if animated then table.create(nBones, 0) else nil,
				fadeAmp = table.create(nBones, 0),
				rkey = if animated then table.create(nBones, 0) else nil,
				flipped = false,
				parity = idx % 2,
				x = 0,
				z = 0,
				tint = white,
				lastShade = 0,
				animIndex = 0,
			}
			table.insert(list, entry)
		end
	end
	return pools
end

-- Keep the course, its height samples and wheel marks local to a run.
function Meadow.new(parent, course, pools)
	local model = Instance.new("Model")
	model.Name = "Wheel path"
	local active = {}
	local stamps = {}
	for _, kind in KINDS do
		active[kind] = {}
		stamps[kind] = {}
	end
	local self = setmetatable({
		course = course,
		parent = model,
		active = active,
		stamps = stamps,
		stamp = 0,
		animList = {},
		retired = {},
		pools = pools,
		track = {},
		tyre = Trail.new(),
		shutter = Shutter.new(),
		trackMinZ = math.huge,
		trackMaxZ = -math.huge,
		hasTrack = false,
		todoKind = {},
		todoHash = {},
		todoX = {},
		todoZ = {},
		last = Vector3.one * 1e6,
		gaze = Vector3.zero,
		nextWind = 0,
		nextClean = 0,
		windTick = 0,
	}, Meadow)

	self.furrow = Furrow.new(model)
	self.roots = Undergrowth.new(model)
	model.Parent = parent
	return self
end

-- Re-evaluate the moving pools of light in fieldLight, including for a
-- stationary rider. Grass and its flowers use the same wind coordinates.
local function pigment(x, z, t, slope, shade, flower, kind)
	local lawn, crest = Light.tone(x, z, t)
	local sun = Terrain.cloud(x, z, t)
	local light = (0.48 + 0.63 * sun) * slope * (0.76 + 0.2 * lawn + 0.17 * crest)
	local k = math.clamp((light - 0.72) * 1.16 + 0.75, 0, 1)
	if flower then
		return flowerBase:Lerp(white, k):Lerp(flowerShade, shade)
	end
	local gleam = Light.gust(x, z, t)
	local tint = Color3.new(
		math.min(1, 0.25 + 0.99 * k + gleam),
		math.min(1, 0.25 + 0.87 * k + gleam),
		math.min(1, 0.388 + 0.6 * k + gleam * 0.33)
	)
	-- A single shadow at the centre of a large patch should not tint
	-- every seed head in it. Their roots already sample the light field.
	if kind == "strokes" then
		return tint:Lerp(outerLight, 0.88)
	end
	if kind == "far" then
		return tint:Lerp(outerLight, 0.72)
	end
	return tint:Lerp(coolShade, shade)
end

local function paint(patch, t, dist)
	local flower = patch.kind == "flower" or patch.kind == "buttercup"
	if t >= patch.nextLight or t + 0.36 < patch.nextLight then
		patch.nextLight = t + 0.14
		patch.tint = pigment(patch.x, patch.z, t, patch.slope, patch.shadow, flower, patch.kind)
		patch.lastShade = -1
	end
	local shade = math.clamp((11 - dist) * 0.14, 0, 1)
	if math.abs(shade - patch.lastShade) > 0.002 then
		patch.lastShade = shade
		local c = patch.tint
		patch.material.Color = if shade == 0
			then c
			elseif flower then c:Lerp(flowerBase, shade * 0.38)
			else Color3.new(c.R * (1 - 0.113 * shade), c.G * (1 - 0.075 * shade), c.B * (1 - 0.16 * shade))
	end
end

local function place(self, kind, x, z)
	local field = self.course.hf
	local hData, mapData = field.h.data, field.map.data
	if kind == "far" or kind == "strokes" then
		-- Keep patches if the centre or any quadrant has grass.
		local q = if kind == "strokes" then Blades.outer / 4 else 4
		if
			fastMapAt(field, mapData, x, z, 0) < 0.12
			and fastMapAt(field, mapData, x - q, z - q, 0) < 0.12
			and fastMapAt(field, mapData, x + q, z - q, 0) < 0.12
			and fastMapAt(field, mapData, x - q, z + q, 0) < 0.12
			and fastMapAt(field, mapData, x + q, z + q, 0) < 0.12
		then
			return false
		end
	else
		local crop = fastMapAt(field, mapData, x, z, 0)
		if crop < 0.12 then
			return false
		end
	end

	local flower = kind == "flower" or kind == "buttercup"
	local random = math.noise(x * 0.069, z * 0.073, 0.5)
	local variant = 1
	if kind == "flower" then
		-- Sample the area covered by the stems. A single point could
		-- turn a diagonal boundary into a solid eight-metre square.
		local mix = Light.violet(x - 2, z - 2)
			+ Light.violet(x + 2, z - 2)
			+ Light.violet(x - 2, z + 2)
			+ Light.violet(x + 2, z + 2)
		variant = if mix > 1.54 then 2 else 1
	end
	local pool = if variant == 2 then "other" else kind
	local entry = table.remove(self.pools[pool])
	if not entry and flower then
		pool = if pool == "other" then "flower" else "other"
		entry = table.remove(self.pools[pool])
	end
	if not entry then
		return nil
	end

	-- Petals face the valley approach. Flipping them around would
	-- make them disappear edge-on in alternating squares.
	local flipped = not flower and math.floor(random * 50) % 2 == 1
	local shade, _, slope = Terrain.light(field, x, z, self.course:wallX(z))
	local tint = pigment(x, z, self.t, slope, shade, flower, kind)

	local isFar = kind == "far" or kind == "strokes"
	local cover = field.ceil.data
	local isMiddle = kind == "middle"
	local flowerCh = if kind == "flower" then 1 else 2
	local bx, bz, nBones = entry.bx, entry.bz, entry.boneCount
	local axArr, ayArr, azArr = entry.ax, entry.ay, entry.az
	local origin = entry.origin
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
			-- paintMap cuts a gap in the grass for the rampart, but the
			-- continuous canopy can still stretch up the 12 m step to its
			-- walkway. Bury the roots inside that gap at the wall's foot.
			if amount < 0.12 then
				local across = px - self.course:wallX(pz)
				if across > 0.5 and across < wallThickness + 0.5 and self.course:wallAt(pz) then
					h = math.min(h, self.course:wallBase(pz))
				end
			end
			-- A distant mesh spans several arch shadows. The illuminated
			-- seed heads give way to the baked shade under each arch,
			-- even when the centre of the same tile is in full sun.
			local occlusion = if field.sun then Field.occlusion(field, px, pz)
				else math.clamp((fastHeightAt(field, cover, px, pz) - 0.08) * 2, 0, 1)
			local flowers = fastMapAt(field, mapData, px, pz, 1)
			-- Carry the same open gaps and flower drifts through the
			-- transition from individual petals to groups of flecks.
			local fill, heart = Light.bloom(px, pz, flowers)
			local drift = math.min(1, fill + heart * 0.5 + flowers * 0.38)
			drop += 0.062 + scatter * 0.09 + occlusion * 0.32 - drift * 0.098
		elseif flower then
			local mass = fastMapAt(field, mapData, px, pz, flowerCh)
			local fill, heart = Light.bloom(px, pz, mass)
			-- The web renderer decides which sites carry flowers. Here a
			-- low stem disappears inside the sward while its neighbours
			-- take the same wind and tyre pressure as the blades.
			local keep = fill * (edgeDensity + (coreDensity - edgeDensity) * heart)
			local density = math.min(1, keep + mass * 0.32)
			drop += (1 - density) * 0.267 - 0.036 - heart * density * 0.088 + scatter * 0.16
		elseif isMiddle then
			drop -= 0.012
		end
		local ax = (if flipped then x - 2 * lx else x) * Units.studs - origin.X
		local ay = (h - drop) * Units.studs - origin.Y
		local az = (if flipped then z - 2 * lz else z) * Units.studs - origin.Z
		if isFar then
			-- Set once in farRoots, after the distance fade is known.
			fadeArr[i] = -1
		else
			local ns = 0.72 * pz - px
			phaseArr[i] = 0.58 * px + 0.32 * pz
			noiseArr[i] = ns
			-- Vary the start of the fade in world space. Adjacent patches
			-- share their border roots, even when one is turned around.
			fadeArr[i] = scatter * 1.8 + 0.42 * math.sin(ns * 0.58)
			keyArr[i] = hash(math.round(px), math.round(pz))
		end
		axArr[i], ayArr[i], azArr[i] = ax, ay, az
	end

	entry.released = false
	entry.fresh = true
	entry.material.Color = tint
	entry.slope, entry.shadow = slope, shade
	-- The wind and the wheels push the stems toward -X. On an uphill
	-- bank the tips need a little lift to keep the track above the soil.
	local bank = (fastHeightAt(field, hData, x - 1, z) - fastHeightAt(field, hData, x + 1, z)) * 0.5
	entry.press = 0.052 - math.clamp(bank, 0, 0.51) * 0.205
	entry.nextLight = self.t + math.abs(random) * 0.36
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

-- Ease the canopy into the painted ground, one root at a time. A single
-- fade for an entire 16 m square leaves a straight line across the grass.
-- Do this only when the streaming window moves, at most once per 2 m.
local function farRoots(patch, eyeX, eyeZ)
	local xx, zz = patch.x - eyeX, patch.z - eyeZ
	local flipped = patch.flipped
	local dir = if flipped then -1 else 1
	local inner, full, roll, outer = 7, 21, 36, 53
	if patch.kind == "strokes" then
		inner, full, roll, outer = 33, 52, 133, 182
	end
	local in2, full2, roll2, out2 = inner * inner, full * full, roll * roll, outer * outer
	local bx, bz, fadeAmp = patch.bx, patch.bz, patch.fadeAmp
	for i = 1, patch.boneCount do
		local dx, dz = xx + dir * bx[i], zz + dir * bz[i]
		local d2 = dx * dx + dz * dz
		-- Only the two transition bands need a distance and smoothstep.
		local level = 0
		if d2 >= out2 or d2 <= in2 then
			level = 96
		elseif d2 < full2 or d2 > roll2 then
			local d = math.sqrt(d2)
			local fade = if d < full then (full - d) / (full - inner) else (d - roll) / (outer - roll)
			level = math.round(fade * fade * (3 - 2 * fade) * 96)
		end
		if fadeAmp[i] == level then
			continue
		end
		fadeAmp[i] = level
		local y = patch.ay[i] - (0.71 * Units.studs / 96) * level
		if flipped then
			patch.bones[i].Transform = CFrame.new(patch.ax[i], y, patch.az[i], -1, 0, 0, 0, 1, 0, 0, 0, -1)
		else
			patch.bones[i].Transform = CFrame.new(patch.ax[i], y, patch.az[i])
		end
	end
end

local function park(patch)
	local bones, sweep = patch.bones, patch.sweep
	for i = 1, patch.boneCount do
		bones[i].Transform = CFrame.identity
		if sweep then
			sweep[i].Transform = CFrame.identity
		end
	end
end

function Meadow:plan(view)
	local eye, direction = view.Position, view.LookVector
	-- Rotating a phone can expose both flanks while the bike is still.
	local cam = workspace.CurrentCamera
	local vp = cam and cam.ViewportSize
	if vp == self.viewport and (eye - self.last).Magnitude < 2 and vector.dot(direction, self.gaze) > 0.98 then
		return
	end
	self.last, self.gaze, self.viewport = eye, direction, vp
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
	local cosCone = 0.29
	if cam then
		local tanH = math.tan(math.rad(cam.FieldOfView * 0.5)) * (vp.X / math.max(1, vp.Y))
		-- Dynamically match horizontal FOV with generous peripheral margin (wider on ultrawide).
		cosCone = math.clamp((0.98 - 0.2 * tanH) / math.sqrt(1 + tanH * tanH), 0.29, 0.66)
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
			if dist2 >= 1024 then
				continue
			end -- 32^2
			local distance = math.sqrt(dist2)
			if dx * dirX + dzDir < distance * cosCone - 7 then
				continue
			end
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

	-- A 16 m square can reach 11.31 m beyond its centre. Keep it until
	-- the last corner has passed through the overlap with the close grass.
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
			if dist2 > 4356 then
				continue
			end -- 66^2
			local distance = math.sqrt(dist2)
			if dx * dirX + dzDir < distance * cosCone - 12 then
				continue
			end
			local h = hash(x, z)
			stFar[h] = stamp
			if actFar[h] == nil then
				nTodo += 1
				todoKind[nTodo], todoHash[nTodo], todoX[nTodo], todoZ[nTodo] = "far", h, x, z
			end
		end
	end

	-- Cover the slopes beyond the last blade with crests and seed heads.
	local actOuter, stOuter = active.strokes, stamps.strokes
	local span = Blades.outer
	local u0, v0 = (math.floor(eyeX / span) + 0.5) * span, (math.floor(eyeZ / span) + 0.5) * span
	for j = -4, 4 do
		local z = v0 + j * span
		local dz = z - eyeZ
		for i = -4, 4 do
			local x = u0 + i * span
			local dx = x - eyeX
			local dist2 = dx * dx + dz * dz
			if dist2 > (4 * span) ^ 2 then
				continue
			end
			if dx * dirX + dz * dirZ < math.sqrt(dist2) * cosCone - 0.75 * span then
				continue
			end
			local h = hash(x, z)
			stOuter[h] = stamp
			if actOuter[h] == nil then
				nTodo += 1
				todoKind[nTodo], todoHash[nTodo], todoX[nTodo], todoZ[nTodo] = "strokes", h, x, z
			end
		end
	end

	local animList = self.animList
	local pools, retired = self.pools, self.retired
	for _, kind in KINDS do
		local actMap, stMap = active[kind], stamps[kind]
		for h, patch in actMap do
			if stMap[h] ~= stamp then
				if patch then
					patch.released = true
					table.insert(retired, patch)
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
				actMap[h], stMap[h] = nil, nil
			end
		end
	end

	for i = 1, nTodo do
		local kind = todoKind[i]
		active[kind][todoHash[i]] = place(self, kind, todoX[i], todoZ[i])
	end
	-- A patch normally leaves one edge of the view and re-enters at
	-- the other in this same call. Only park roots that stayed unused.
	for _, patch in retired do
		if patch.released then
			park(patch)
		end
	end
	table.clear(retired)
	for _, patch in actFar do
		if patch then
			farRoots(patch, eyeX, eyeZ)
		end
	end
	for _, patch in actOuter do
		if patch then
			farRoots(patch, eyeX, eyeZ)
		end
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
				if not prev or stamp > prev then
					track[id] = stamp
				end
				if z < self.trackMinZ then
					self.trackMinZ = z
				end
				if z > self.trackMaxZ then
					self.trackMaxZ = z
				end
				self.hasTrack = true
			end
		end
	end
end

function Meadow:update(view, rider, t, sample, reset)
	self.t = t
	self:plan(view)
	self.tyre:update(self, rider, sample or rider, t, reset)
	local track = self.track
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
	local cam = workspace.CurrentCamera
	local shutter = self.shutter
	local open = shutter:frame(view, sample or rider, if cam then cam.FieldOfView else 60)
	self.furrow:update(self, sample or rider, t, open)
	self.roots:update(self.course, sample or rider, t, open)
	if t < self.nextWind and self.windPlan == self.stamp then
		return
	end
	self.windPlan = self.stamp
	self.nextWind = t + 1 / 72
	-- Distant, static geometry still catches wind-driven light.
	for _, kind in { "far", "strokes" } do
		for _, patch in self.active[kind] do
			if patch and t >= patch.nextLight then
				paint(patch, t, 100)
				patch.nextLight = t + 0.36
			end
		end
	end
	local tickParity = (self.windTick + 1) % 2
	self.windTick = tickParity

	local eye = view.Position
	local look = view.LookVector
	local right = view.RightVector
	local eyeX, eyeZ = eye.X, eye.Z
	local lookX, lookZ = look.X, look.Z
	local rightX, rightZ = right.X, right.Z
	local tanH = 1.65
	if cam then
		local vp = cam.ViewportSize
		tanH = math.tan(math.rad(cam.FieldOfView * 0.5)) * (vp.X / math.max(1, vp.Y)) * 1.18
	end

	Exposure.update(open)
	local scale = Units.studs
	local tWave = t * 2.6
	local tFlut = t * 5.1
	local hasTrack = self.hasTrack
	local trMinZ, trMaxZ = self.trackMinZ - 5.5, self.trackMaxZ + 5.5
	local animList = self.animList

	for pi = 1, #animList do
		local patch = animList[pi]
		local dx, dz = patch.x - eyeX, patch.z - eyeZ
		local d2 = dx * dx + dz * dz
		local kind = patch.kind
		local isNear = kind == "near"
		local halfDiag = if isNear then 3.5 else 6.2
		local checkTrack = hasTrack and patch.z >= trMinZ and patch.z <= trMaxZ
		-- A reused patch has no bind pose at the new location. Place it
		-- directly in the current wind and shutter on its first frame,
		-- before culling, so no stem is left at its previous location.
		if not patch.fresh then
			if d2 > 1156 then
				continue
			end
			local fwd = dx * lookX + dz * lookZ
			if fwd < -halfDiag then
				continue
			end
			local side = dx * rightX + dz * rightZ
			if math.abs(side) > math.max(0, fwd) * tanH + halfDiag then
				continue
			end
			if d2 > 256 and not checkTrack and patch.parity ~= tickParity then
				continue
			end
		end
		patch.fresh = false

		local dist = math.sqrt(d2)
		paint(patch, t, dist)

		-- A corner can be much closer than the patch centre. Sink each
		-- root below the terrain before the streaming window reaches it.
		local start = if isNear then 5.7 elseif kind == "middle" then 12.5 else 14.5
		local endAt = if isNear then 10.1 elseif kind == "middle" then 24 else 26
		local invFade = 1 / (endAt * endAt - start * start)
		local fall = if kind == "middle" or isNear then 0.53 else 0.61

		local bones = patch.bones
		local axArr, ayArr, azArr = patch.ax, patch.ay, patch.az
		local phaseArr, noiseArr, fadeArr, keyArr = patch.phase, patch.noise, patch.fadeAmp, patch.rkey
		local nBones = patch.boneCount
		local sweep = patch.sweep
		local flowers = kind == "flower" or kind == "buttercup"
		local halfStroke = (if flowers then -0.5 else 0.5) * scale
		local y0 = patch.origin.Y / scale - eye.Y + (if flowers then 0.36 else 0.18)
		local bx, bz = patch.bx, patch.bz
		local sign = if patch.flipped then -1 else 1
		for i = 1, nBones do
			local pushed = 0
			if checkTrack then
				local ts = track[keyArr[i]]
				if ts then
					pushed = math.clamp((ts - t) * 0.75, 0, 1)
				end
			end
			local flutter = math.sin(tFlut + noiseArr[i])
			local rz = 0.13 + 0.11 * math.sin(tWave + phaseArr[i]) + 0.048 * flutter + pushed * 0.65
			local rx = 0.075 * flutter
			local cx, sx = math.cos(rx), math.sin(rx)
			local cz, sz = math.cos(rz), math.sin(rz)
			local ex, ez = dx + sign * bx[i], dz + sign * bz[i]
			local fade = math.clamp((ex * ex + ez * ez - start * start) * invFade + fadeArr[i] * 0.08, 0, 1)
			local dy = -patch.press * pushed - fall * fade * fade * (3 - 2 * fade)
			if flowers then
				-- Retreat below the canopy at the near end of the lens.
				local clear = math.clamp((lensFull - math.sqrt(ex * ex + ez * ez)) / (lensFull - lensClear), 0, 1)
				dy -= fall * clear * clear * (3 - 2 * clear)
			end
			local stroke = vector.zero
			if open > 0 then
				local ray = vector.create(ex, y0 + ayArr[i] / scale + dy, ez)
				stroke = shutter:stroke(ray) * halfStroke
			end
			local ax, ay, az = axArr[i], ayArr[i] + dy * scale, azArr[i]
			local r00, r01, r10, r11 = sign * cz, -sign * sz, cx * sz, cx * cz
			local r20, r21, r22 = sign * sx * sz, sign * sx * cz, sign * cx
			bones[i].Transform =
				CFrame.new(ax - stroke.X, ay - stroke.Y, az - stroke.Z, r00, r01, 0, r10, r11, -sx, r20, r21, r22)
			sweep[i].Transform =
				CFrame.new(ax + stroke.X, ay + stroke.Y, az + stroke.Z, r00, r01, 0, r10, r11, -sx, r20, r21, r22)
		end
	end
end

function Meadow:destroy()
	for _, patches in self.active do
		for _, patch in patches do
			if patch then
				park(patch)
				patch.animIndex = 0
				table.insert(self.pools[patch.pool], patch)
			end
		end
	end
	self.parent:Destroy()
	self.roots.m:Destroy()
end

return Meadow
