--!native
--!optimize 2
-- Native 1-based SIMD vector port of ClothSim for Roblox clients.
-- Preserves the exact 13x17 mesh, 2x120 Hz substeps, 5 Gauss-Seidel constraint
-- iterations, exact row-major solve order, aero forces, unDimple and colliders.
local E = game:GetService("ReplicatedStorage").Engine
local K = require(E.sim.cape.ClothSim).CAPE_CLOTH
local TAU = math.pi * 2

local function smooth(a: number, b: number, x: number): number
	if x <= a then return 0 end
	if x >= b then return 1 end
	local t = (x - a) / (b - a)
	return t * t * (3 - 2 * t)
end

local function widthAt(t: number): number
	return K.widthTop + (K.widthBottom - K.widthTop) * t ^ K.yoke
end

local function makeSmoothedBack(z, nx: number, ny: number)
	local n = nx * ny
	local a = table.create(n)
	for i = 0, n - 1 do
		a[i + 1] = z[i]
	end
	for _ = 1, 2 do
		local b = table.create(n)
		for j = 0, ny - 1 do
			local j0 = if j > 0 then j - 1 else 0
			local j1 = if j + 1 < ny then j + 1 else ny - 1
			for i = 0, nx - 1 do
				local i0 = if i > 0 then i - 1 else 0
				local i1 = if i + 1 < nx then i + 1 else nx - 1
				local sum, cnt = 0, 0
				for y = j0, j1 do
					local row = y * nx
					for x = i0, i1 do
						sum += a[row + x + 1]
						cnt += 1
					end
				end
				b[j * nx + i + 1] = sum / cnt
			end
		end
		a = b
	end
	local drop = K.backSmoothDrop
	local maxZ = -1e9
	for i = 0, n - 1 do
		local lo = z[i] - drop
		if a[i + 1] < lo then a[i + 1] = lo end
		if a[i + 1] > maxZ then maxZ = a[i + 1] end
	end
	return a, maxZ
end

local function aabbOverlap(aMin: vector, aMax: vector, bMin: vector, bMax: vector): boolean
	return aMin.x <= bMax.x and aMax.x >= bMin.x
		and aMin.y <= bMax.y and aMax.y >= bMin.y
		and aMin.z <= bMax.z and aMax.z >= bMin.z
end

local CapeCloth = {}
CapeCloth.__index = CapeCloth

function CapeCloth.new()
	local cols, rows = K.cols, K.rows
	local n = cols * rows
	local self = setmetatable({
		cols = cols, rows = rows, n = n,
		energy = 0,
		pos = table.create(n, vector.zero),
		prev = table.create(n, vector.zero),
		vel = table.create(n, vector.zero),
		acc = table.create(n, vector.zero),
		hang = table.create(n, vector.zero),
		wing = table.create(n, vector.zero),
		shelter = table.create(n, 1),
		touch = table.create(n, false),
		triW = table.create(n, 0),
		dnrm = table.create(n, vector.zero),
		dlap = table.create(n, 0),
		rowS = table.create(rows, 1),
		rowK = table.create(rows, 1),
		anchorPrev = { vector.zero, vector.zero, vector.zero },
		pinTo = { vector.zero, vector.zero, vector.zero },
		velPrev = vector.zero, accLat = vector.zero,
		vyLP = 0, accY = 0, ceilSlope = 0.3,
		seenTime = 0 / 0, owed = 0, lag = vector.zero,
		initialised = false,
		ph1 = 0, ph2 = 1.3, ph3 = 0.4, phM = 0, phG = 0,
		spread = 0, open = 0,
		wasFlat = false,
		weftCH = K.weft[2] * 0.5,
		spine = vector.create(0, 1, 0),
		backCache = {},
	}, CapeCloth)

	local hang, wing = self.hang, self.wing
	for r = 0, rows - 1 do
		local t = r / (rows - 1)
		local w = widthAt(t)
		for c = 0, cols - 1 do
			local idx = r * cols + c + 1
			local u = c / (cols - 1) - 0.5
			hang[idx] = vector.create(u * w, -t * K.length, 0.12 + 0.05 * t)
			local un = 2 * u
			wing[idx] = vector.create(
				u * w * (1 + K.glideSpread * t),
				-0.3 * t + 0.11 * math.sin(math.pi * t) - 0.26 * un * un * t,
				0.1 + t * K.length * 0.88
			)
		end
	end

	local function duDv(i: number, j: number)
		local hi, hj = hang[i], hang[j]
		local du = math.abs(hi.x - hj.x)
		local dy, dz = hi.y - hj.y, hi.z - hj.z
		local dv = math.sqrt(dy * dy + dz * dz)
		return du, dv, math.sqrt(du * du + dv * dv)
	end

	local weftDu, weftL0, weftL = table.create(rows, 0), table.create(rows, 0), table.create(rows, 0)
	local bwL, bwL2 = table.create(rows, 0), table.create(rows, 0)
	for r = 2, rows do
		local i = (r - 1) * cols + 1
		local du, _, L0 = duDv(i, i + 1)
		weftDu[r], weftL0[r], weftL[r] = du, L0, L0
		bwL[r] = L0 * 2
		bwL2[r] = (L0 * 2) ^ 2
	end
	self.weftDu, self.weftL0, self.weftL, self.bwL, self.bwL2 = weftDu, weftL0, weftL, bwL, bwL2

	local nWarp = n - cols
	local warpDu, warpDv, warpL0, warpL = table.create(nWarp), table.create(nWarp), table.create(nWarp), table.create(nWarp)
	for i = 1, nWarp do
		local du, dv, L0 = duDv(i, i + cols)
		warpDu[i], warpDv[i], warpL0[i], warpL[i] = du, dv, L0, L0
	end
	self.warpDu, self.warpDv, self.warpL0, self.warpL = warpDu, warpDv, warpL0, warpL

	local nq = (cols - 1) * (rows - 1)
	local sh1Du, sh1Dv, sh1L0, sh1L = table.create(nq), table.create(nq), table.create(nq), table.create(nq)
	local sh2Du, sh2Dv, sh2L0, sh2L = table.create(nq), table.create(nq), table.create(nq), table.create(nq)
	for r = 0, rows - 2 do
		for c = 1, cols - 1 do
			local q = r * (cols - 1) + c
			local i = r * cols + c
			local du1, dv1, l01 = duDv(i, i + cols + 1)
			local du2, dv2, l02 = duDv(i + 1, i + cols)
			sh1Du[q], sh1Dv[q], sh1L0[q], sh1L[q] = du1, dv1, l01, l01
			sh2Du[q], sh2Dv[q], sh2L0[q], sh2L[q] = du2, dv2, l02, l02
		end
	end
	self.sh1Du, self.sh1Dv, self.sh1L0, self.sh1L = sh1Du, sh1Dv, sh1L0, sh1L
	self.sh2Du, self.sh2Dv, self.sh2L0, self.sh2L = sh2Du, sh2Dv, sh2L0, sh2L

	local nBWarp = n - 2 * cols
	local bwpDu, bwpDv, bwpL0, bwpL, bwpL2 = table.create(nBWarp), table.create(nBWarp), table.create(nBWarp), table.create(nBWarp), table.create(nBWarp)
	for i = 1, nBWarp do
		local du, dv, L0 = duDv(i, i + 2 * cols)
		bwpDu[i], bwpDv[i], bwpL0[i], bwpL[i], bwpL2[i] = du, dv, L0, L0, L0 * L0
	end
	self.bwpDu, self.bwpDv, self.bwpL0, self.bwpL, self.bwpL2 = bwpDu, bwpDv, bwpL0, bwpL, bwpL2

	local batI, batJ, batR, batS, batDu, batL0, batL, batL2 = {}, {}, {}, {}, {}, {}, {}, {}
	local qStep, half = (cols - 1) / 4, (cols - 1) / 2
	local function addBat(r: number, i: number, j: number, s: number)
		local idx = #batI + 1
		local du, _, L0 = duDv(i, j)
		batI[idx], batJ[idx], batR[idx], batS[idx] = i, j, r, s
		batDu[idx], batL0[idx], batL[idx], batL2[idx] = du, L0, L0, L0 * L0
	end
	for r = 2, rows do
		local o = (r - 1) * cols + 1
		for k = 0, 3 do
			addBat(r, o + math.floor(k * qStep + 0.5), o + math.floor((k + 1) * qStep + 0.5), 1)
		end
		addBat(r, o, o + half, 2)
		addBat(r, o + half, o + cols - 1, 2)
		addBat(r, o, o + cols - 1, 3)
	end
	self.batN = #batI
	self.batI, self.batJ, self.batR, self.batS = batI, batJ, batR, batS
	self.batDu, self.batL0, self.batL, self.batL2 = batDu, batL0, batL, batL2

	local nTeth = n - 2 * cols
	local thDu, thDv, thX, thL0, thL, thL2 = table.create(nTeth), table.create(nTeth), table.create(nTeth), table.create(nTeth), table.create(nTeth), table.create(nTeth)
	local slack = K.tetherSlack
	for k = 1, nTeth do
		local j = k + 2 * cols
		local i = ((j - 1) % cols) + 1
		local du, dv, L0 = duDv(i, j)
		thDu[k], thDv[k], thX[k], thL0[k] = du, dv, math.abs(hang[i].x), L0
		local L = L0 * slack
		thL[k], thL2[k] = L, L * L
	end
	self.thDu, self.thDv, self.thX, self.thL0, self.thL, self.thL2 = thDu, thDv, thX, thL0, thL, thL2

	local b0, b1, b2 = table.create(cols), table.create(cols), table.create(cols)
	for c = 1, cols do
		local u = (c - 1) / (cols - 1)
		b0[c], b1[c], b2[c] = (1 - u) * (1 - u), 2 * u * (1 - u), u * u
	end
	self.b0, self.b1, self.b2 = b0, b1, b2

	local qInv2Area, qES1, qEC1, qES2, qEC2, qFS3, qFC3, qStatic, qWave =
		table.create(nq), table.create(nq), table.create(nq), table.create(nq), table.create(nq),
		table.create(nq), table.create(nq), table.create(nq), table.create(nq, 0)
	local cnt = table.create(n, 0)
	for r = 0, rows - 2 do
		for c = 0, cols - 2 do
			local k = r * (cols - 1) + c + 1
			local v = (r + 0.5) / (rows - 1)
			local un = 2 * (c + 0.5) / (cols - 1) - 1
			local s = v * K.length
			local w = widthAt(v)
			qInv2Area[k] = 1 / ((w / (cols - 1)) * (K.length / (rows - 1)))
			local p1 = TAU * s / K.s1.lambda + K.s1.skew * un
			local p2 = TAU * s / K.s2.lambda + K.s2.skew * un
			local p3 = TAU * s / K.flutter.lambda + K.flutter.skew * un
			local qE = v ^ 1.1
			local h = smooth(K.flutter.from, 1, v)
			local qF = h * h * (0.65 + 0.35 * math.abs(un))
			-- Precompute trig terms so sin(p - ph) = sin(p)*cos(ph) - cos(p)*sin(ph) uses 0 sin() per quad.
			qES1[k], qEC1[k] = qE * math.sin(p1), qE * math.cos(p1)
			qES2[k], qEC2[k] = qE * math.sin(p2), qE * math.cos(p2)
			qFS3[k], qFC3[k] = qF * math.sin(p3), qF * math.cos(p3)
			qStatic[k] = smooth(0.04, 0.4, v) * math.cos(math.pi * un)
			local i0 = r * cols + c + 1
			cnt[i0] += 1; cnt[i0 + 1] += 2; cnt[i0 + cols] += 2; cnt[i0 + cols + 1] += 1
		end
	end
	for i = 1, n do self.triW[i] = K.drag / cnt[i] end
	self.qInv2Area, self.qES1, self.qEC1, self.qES2, self.qEC2, self.qFS3, self.qFC3, self.qStatic, self.qWave =
		qInv2Area, qES1, qEC1, qES2, qEC2, qFS3, qFC3, qStatic, qWave

	self.capA = table.create(8, vector.zero)
	self.capB = table.create(8, vector.zero)
	self.capMin = table.create(8, vector.zero)
	self.capMax = table.create(8, vector.zero)
	self.capInvL2 = table.create(8, 0)
	self.capR = table.create(8, 0)
	self.capR2 = table.create(8, 0)
	self.capN = 0

	self.elN = 0
	self.elPos = vector.zero
	self.elAx, self.elAy, self.elAz = vector.zero, vector.zero, vector.zero
	self.elRx, self.elRy, self.elRz = 0, 0, 0
	self.elIRx, self.elIRy, self.elIRz = 0, 0, 0
	self.elMin, self.elMax = vector.zero, vector.zero

	self.backN = 0
	self.backO = table.create(4, vector.zero)
	self.backAx = table.create(4, vector.zero)
	self.backAy = table.create(4, vector.zero)
	self.backAz = table.create(4, vector.zero)
	self.backX0 = table.create(4, 0)
	self.backY0 = table.create(4, 0)
	self.backCell = table.create(4, 0)
	self.backInvCell = table.create(4, 0)
	self.backNx = table.create(4, 0)
	self.backNy = table.create(4, 0)
	self.backMaxNeed = table.create(4, 0)
	self.backZ = table.create(4)
	return self
end

function CapeCloth:prepColliders(d)
	local m = K.skin
	local capA_in, capB_in, capR_in = d.capA, d.capB, d.capR
	local cn = d.capsuleCount
	local capA, capB, capMin, capMax, capInvL2, capR, capR2 =
		self.capA, self.capB, self.capMin, self.capMax, self.capInvL2, self.capR, self.capR2
	local acY = d.ac.y
	local pad = K.capsulePad
	for k = 1, cn do
		local aV = capA_in[k]
		local bEnd = capB_in[k]
		local bV = bEnd - aV
		local l2 = vector.dot(bV, bV)
		local drop = acY - (if aV.y > bEnd.y then aV.y else bEnd.y)
		local r = capR_in[k] + m + pad * smooth(0.2, 0.42, drop)
		local rV = vector.create(r, r, r)
		capA[k] = aV
		capB[k] = bV
		capMin[k] = vector.min(aV, bEnd) - rV
		capMax[k] = vector.max(aV, bEnd) + rV
		capInvL2[k] = if l2 > 1e-9 then 1 / l2 else 0
		capR[k] = r
		capR2[k] = r * r
	end
	self.capN = cn

	local en = d.ellipsoidCount
	self.elN = en
	if en > 0 then
		local pos = d.elPos
		self.elPos = pos
		self.elAx, self.elAy, self.elAz = d.elAx, d.elAy, d.elAz
		local r0, r1, r2 = d.elRx + m + pad, d.elRy + m, d.elRz + m
		self.elRx, self.elRy, self.elRz = r0, r1, r2
		self.elIRx, self.elIRy, self.elIRz = 1 / r0, 1 / r1, 1 / r2
		local rMax = math.max(r0, r1, r2)
		local rV = vector.create(rMax, rMax, rMax)
		self.elMin = pos - rV
		self.elMax = pos + rV
	end

	local backs = d.backs
	local bn = #backs
	self.backN = bn
	local bCache = self.backCache
	for k = 1, bn do
		local f = backs[k]
		local entry = bCache[f.z]
		if not entry then
			local zf, maxZ = makeSmoothedBack(f.z, f.nx, f.ny)
			entry = { z = zf, maxZ = maxZ }
			bCache[f.z] = entry
		end
		self.backZ[k] = entry.z
		self.backMaxNeed[k] = entry.maxZ + m
		self.backO[k], self.backAx[k], self.backAy[k], self.backAz[k] = f.o, f.ax, f.ay, f.az
		self.backX0[k], self.backY0[k] = f.x0, f.y0
		self.backCell[k], self.backInvCell[k] = f.cell, 1 / f.cell
		self.backNx[k], self.backNy[k] = f.nx, f.ny
	end
end

function CapeCloth:collideAll(d)
	local pos, touch = self.pos, self.touch
	local cols, rows, n = self.cols, self.rows, self.n
	local m = K.skin
	local lag = self.lag
	local hasLag = lag ~= vector.zero

	-- Compute separate AABBs for neck rows (1..neckRows) and lower rows (neckRows+1..rows-1)
	-- so trailing rows skip Torso/Pelvis dorsal checks when only the upper collar is near the back.
	local neckRows = K.neckRows
	local neckEnd = (neckRows + 1) * cols
	local uMin = pos[cols + 1]
	local uMax = uMin
	for i = cols + 2, neckEnd do
		local p = pos[i]
		uMin = vector.min(uMin, p)
		uMax = vector.max(uMax, p)
	end
	local lMin = pos[neckEnd + 1]
	local lMax = lMin
	for i = neckEnd + 2, n do
		local p = pos[i]
		lMin = vector.min(lMin, p)
		lMax = vector.max(lMax, p)
	end
	local cMin = vector.min(uMin, lMin)
	local cMax = vector.max(uMax, lMax)
	if hasLag then
		cMin += lag; cMax += lag
		uMin += lag; uMax += lag
		lMin += lag; lMax += lag
	end

	local activeCaps = 0
	local capA, capB, capMin, capMax, capInvL2, capR, capR2 =
		self.capA, self.capB, self.capMin, self.capMax, self.capInvL2, self.capR, self.capR2
	local ac1, ac2, ac3, ac4 = false, false, false, false
	local cn = self.capN
	if cn == 4 then
		ac1 = aabbOverlap(cMin, cMax, capMin[1], capMax[1])
		ac2 = aabbOverlap(cMin, cMax, capMin[2], capMax[2])
		ac3 = aabbOverlap(cMin, cMax, capMin[3], capMax[3])
		ac4 = aabbOverlap(cMin, cMax, capMin[4], capMax[4])
		if ac1 then activeCaps += 1 end
		if ac2 then activeCaps += 1 end
		if ac3 then activeCaps += 1 end
		if ac4 then activeCaps += 1 end
	elseif cn > 0 then
		activeCaps = cn
	end

	local hasEl = self.elN > 0 and aabbOverlap(cMin, cMax, self.elMin, self.elMax)
	local groundMin = d.groundY + 0.03
	local hasGround = cMin.y < groundMin

	local bn = self.backN
	local backO, backAx, backAy, backAz = self.backO, self.backAx, self.backAy, self.backAz
	local backX0, backY0, backCell, backInvCell = self.backX0, self.backY0, self.backCell, self.backInvCell
	local backNx, backNy, backMaxNeed, backZ = self.backNx, self.backNy, self.backMaxNeed, self.backZ
	local b1O, b1Ax, b1Ay, b1Az, b1X0, b1Y0, b1C, b1IC, b1Nx, b1Ny, b1MN, b1Z
	local b2O, b2Ax, b2Ay, b2Az, b2X0, b2Y0, b2C, b2IC, b2Nx, b2Ny, b2MN, b2Z
	local hasB1, hasB2 = false, false
	local hasB1U, hasB2U, hasB1L, hasB2L = false, false, false, false
	if bn == 2 then
		b1O, b1Ax, b1Ay, b1Az = backO[1], backAx[1], backAy[1], backAz[1]
		b1X0, b1Y0, b1C, b1IC, b1Nx, b1Ny, b1MN, b1Z = backX0[1], backY0[1], backCell[1], backInvCell[1], backNx[1], backNy[1], backMaxNeed[1], backZ[1]
		b2O, b2Ax, b2Ay, b2Az = backO[2], backAx[2], backAy[2], backAz[2]
		b2X0, b2Y0, b2C, b2IC, b2Nx, b2Ny, b2MN, b2Z = backX0[2], backY0[2], backCell[2], backInvCell[2], backNx[2], backNy[2], backMaxNeed[2], backZ[2]
		local p1U = vector.create(if b1Az.x > 0 then uMin.x else uMax.x, if b1Az.y > 0 then uMin.y else uMax.y, if b1Az.z > 0 then uMin.z else uMax.z)
		local p1L = vector.create(if b1Az.x > 0 then lMin.x else lMax.x, if b1Az.y > 0 then lMin.y else lMax.y, if b1Az.z > 0 then lMin.z else lMax.z)
		hasB1U = vector.dot(p1U - b1O, b1Az) < b1MN
		hasB1L = vector.dot(p1L - b1O, b1Az) < b1MN
		hasB1 = hasB1U or hasB1L
		local p2U = vector.create(if b2Az.x > 0 then uMin.x else uMax.x, if b2Az.y > 0 then uMin.y else uMax.y, if b2Az.z > 0 then uMin.z else uMax.z)
		local p2L = vector.create(if b2Az.x > 0 then lMin.x else lMax.x, if b2Az.y > 0 then lMin.y else lMax.y, if b2Az.z > 0 then lMin.z else lMax.z)
		hasB2U = vector.dot(p2U - b2O, b2Az) < b2MN
		hasB2L = vector.dot(p2L - b2O, b2Az) < b2MN
		hasB2 = hasB2U or hasB2L
	end

	local sp = self.spine
	local neckRise0, neckRise1 = K.neckRise[1], K.neckRise[2]
	local ceil0, ceilSlope, ceilK = K.ceil[1], self.ceilSlope, K.ceilK
	local elPos, elAx, elAy, elAz = self.elPos, self.elAx, self.elAy, self.elAz
	local elRx, elRy, elRz = self.elRx, self.elRy, self.elRz
	local elIRx, elIRy, elIRz = self.elIRx, self.elIRy, self.elIRz
	local noSolids = activeCaps == 0 and not hasEl and not hasGround

	-- Fast path (~95% of downhill riding): no capsule/ellipsoid/ground overlap, zero lag, 2 dorsal fields.
	if noSolids and not hasLag and bn == 2 then
		-- Neck rows (1 .. neckRows)
		for row = 1, neckRows do
			local rowBase = row * cols
			local neckLimit = neckRise0 + neckRise1 * row
			for col = 1, cols do
				local i = rowBase + col
				local p0 = pos[i]
				local p = p0
				local over = vector.dot(p - pos[col], sp) - neckLimit
				if over > 0 then p -= sp * over end
				if hasB1U then
					local r1 = p - b1O
					local lz = vector.dot(r1, b1Az)
					if lz < b1MN then
						local gy = (vector.dot(r1, b1Ay) - b1Y0) * b1IC
						if gy >= -1.5 and gy <= b1Ny + 0.5 then
							local gxR = (vector.dot(r1, b1Ax) - b1X0) * b1IC
							local ox = if gxR < 0 then -gxR elseif gxR > b1Nx - 1 then gxR - (b1Nx - 1) else 0
							if ox * b1C <= 0.22 then
								if gy < 0 then gy = 0 elseif gy > b1Ny - 1.001 then gy = b1Ny - 1.001 end
								local gx = if gxR < 0 then 0 elseif gxR > b1Nx - 1.001 then b1Nx - 1.001 else gxR
								local ix, iy = math.floor(gx), math.floor(gy)
								local fx, fy = gx - ix, gy - iy
								local base = iy * b1Nx + ix + 1
								local z00, z10 = b1Z[base], b1Z[base + 1]
								local z01, z11 = b1Z[base + b1Nx], b1Z[base + b1Nx + 1]
								local need = (z00 + (z10 - z00) * fx) * (1 - fy) + (z01 + (z11 - z01) * fx) * fy + m - ox * b1C * 1.6
								if lz < need then p += b1Az * (need - lz) end
							end
						end
					end
				end
				if hasB2U then
					local r2 = p - b2O
					local lz = vector.dot(r2, b2Az)
					if lz < b2MN then
						local gy = (vector.dot(r2, b2Ay) - b2Y0) * b2IC
						if gy >= -1.5 and gy <= b2Ny + 0.5 then
							local gxR = (vector.dot(r2, b2Ax) - b2X0) * b2IC
							local ox = if gxR < 0 then -gxR elseif gxR > b2Nx - 1 then gxR - (b2Nx - 1) else 0
							if ox * b2C <= 0.22 then
								if gy < 0 then gy = 0 elseif gy > b2Ny - 1.001 then gy = b2Ny - 1.001 end
								local gx = if gxR < 0 then 0 elseif gxR > b2Nx - 1.001 then b2Nx - 1.001 else gxR
								local ix, iy = math.floor(gx), math.floor(gy)
								local fx, fy = gx - ix, gy - iy
								local base = iy * b2Nx + ix + 1
								local z00, z10 = b2Z[base], b2Z[base + 1]
								local z01, z11 = b2Z[base + b2Nx], b2Z[base + b2Nx + 1]
								local need = (z00 + (z10 - z00) * fx) * (1 - fy) + (z01 + (z11 - z01) * fx) * fy + m - ox * b2C * 1.6
								if lz < need then p += b2Az * (need - lz) end
							end
						end
					end
				end
				if p ~= p0 then
					pos[i] = p
					touch[i] = true
				end
			end
		end
		-- Lower rows (neckRows + 1 .. rows - 1)
		if not hasB1L and not hasB2L then
			-- Ultra-fast ceiling-only pass for trailing rows
			for row = neckRows + 1, rows - 1 do
				local rowBase = row * cols
				for col = 1, cols do
					local i = rowBase + col
					local p = pos[i]
					local pinP = pos[col]
					local dy = p.y - pinP.y
					if dy > ceil0 then
						local dx, dz = p.x - pinP.x, p.z - pinP.z
						local over = dy - (ceil0 + ceilSlope * math.sqrt(dx * dx + dz * dz))
						if over > 0 then
							pos[i] = vector.create(p.x, p.y - over * ceilK, p.z)
							touch[i] = true
						end
					end
				end
			end
		else
			for row = neckRows + 1, rows - 1 do
				local rowBase = row * cols
				for col = 1, cols do
					local i = rowBase + col
					local p0 = pos[i]
					local p = p0
					local pinP = pos[col]
					local dy = p.y - pinP.y
					if dy > ceil0 then
						local dx, dz = p.x - pinP.x, p.z - pinP.z
						local over = dy - (ceil0 + ceilSlope * math.sqrt(dx * dx + dz * dz))
						if over > 0 then p = vector.create(p.x, p.y - over * ceilK, p.z) end
					end
					if hasB1L then
						local r1 = p - b1O
						local lz = vector.dot(r1, b1Az)
						if lz < b1MN then
							local gy = (vector.dot(r1, b1Ay) - b1Y0) * b1IC
							if gy >= -1.5 and gy <= b1Ny + 0.5 then
								local gxR = (vector.dot(r1, b1Ax) - b1X0) * b1IC
								local ox = if gxR < 0 then -gxR elseif gxR > b1Nx - 1 then gxR - (b1Nx - 1) else 0
								if ox * b1C <= 0.22 then
									if gy < 0 then gy = 0 elseif gy > b1Ny - 1.001 then gy = b1Ny - 1.001 end
									local gx = if gxR < 0 then 0 elseif gxR > b1Nx - 1.001 then b1Nx - 1.001 else gxR
									local ix, iy = math.floor(gx), math.floor(gy)
									local fx, fy = gx - ix, gy - iy
									local base = iy * b1Nx + ix + 1
									local z00, z10 = b1Z[base], b1Z[base + 1]
									local z01, z11 = b1Z[base + b1Nx], b1Z[base + b1Nx + 1]
									local need = (z00 + (z10 - z00) * fx) * (1 - fy) + (z01 + (z11 - z01) * fx) * fy + m - ox * b1C * 1.6
									if lz < need then p += b1Az * (need - lz) end
								end
							end
						end
					end
					if hasB2L then
						local r2 = p - b2O
						local lz = vector.dot(r2, b2Az)
						if lz < b2MN then
							local gy = (vector.dot(r2, b2Ay) - b2Y0) * b2IC
							if gy >= -1.5 and gy <= b2Ny + 0.5 then
								local gxR = (vector.dot(r2, b2Ax) - b2X0) * b2IC
								local ox = if gxR < 0 then -gxR elseif gxR > b2Nx - 1 then gxR - (b2Nx - 1) else 0
								if ox * b2C <= 0.22 then
									if gy < 0 then gy = 0 elseif gy > b2Ny - 1.001 then gy = b2Ny - 1.001 end
									local gx = if gxR < 0 then 0 elseif gxR > b2Nx - 1.001 then b2Nx - 1.001 else gxR
									local ix, iy = math.floor(gx), math.floor(gy)
									local fx, fy = gx - ix, gy - iy
									local base = iy * b2Nx + ix + 1
									local z00, z10 = b2Z[base], b2Z[base + 1]
									local z01, z11 = b2Z[base + b2Nx], b2Z[base + b2Nx + 1]
									local need = (z00 + (z10 - z00) * fx) * (1 - fy) + (z01 + (z11 - z01) * fx) * fy + m - ox * b2C * 1.6
									if lz < need then p += b2Az * (need - lz) end
								end
							end
						end
					end
					if p ~= p0 then
						pos[i] = p
						touch[i] = true
					end
				end
			end
		end
		return
	end

	for row = 1, rows - 1 do
		local rowBase = row * cols
		local isNeck = row <= neckRows
		local neckLimit = neckRise0 + neckRise1 * row
		for col = 1, cols do
			local i = rowBase + col
			local p0 = if hasLag then pos[i] + lag else pos[i]
			local p = p0

			if not noSolids then
				if activeCaps > 0 then
					if cn == 4 then
						if ac1 then
							local q = p - capA[1]
							local q2 = vector.dot(q, q)
							if q2 < capR2[1] and q2 > 1e-12 then
								local ql = math.sqrt(q2)
								p += q * ((capR[1] - ql) / ql)
							end
						end
						if ac2 then
							local a, b = capA[2], capB[2]
							local t = vector.dot(p - a, b) * capInvL2[2]
							if t < 0 then t = 0 elseif t > 1 then t = 1 end
							local q = p - (a + b * t)
							local q2 = vector.dot(q, q)
							if q2 < capR2[2] and q2 > 1e-12 then
								local ql = math.sqrt(q2)
								p += q * ((capR[2] - ql) / ql)
							end
						end
						if ac3 then
							local a, b = capA[3], capB[3]
							local t = vector.dot(p - a, b) * capInvL2[3]
							if t < 0 then t = 0 elseif t > 1 then t = 1 end
							local q = p - (a + b * t)
							local q2 = vector.dot(q, q)
							if q2 < capR2[3] and q2 > 1e-12 then
								local ql = math.sqrt(q2)
								p += q * ((capR[3] - ql) / ql)
							end
						end
						if ac4 then
							local a, b = capA[4], capB[4]
							local t = vector.dot(p - a, b) * capInvL2[4]
							if t < 0 then t = 0 elseif t > 1 then t = 1 end
							local q = p - (a + b * t)
							local q2 = vector.dot(q, q)
							if q2 < capR2[4] and q2 > 1e-12 then
								local ql = math.sqrt(q2)
								p += q * ((capR[4] - ql) / ql)
							end
						end
					else
						for k = 1, cn do
							local a, b, invL2 = capA[k], capB[k], capInvL2[k]
							local q
							if invL2 > 0 then
								local t = vector.dot(p - a, b) * invL2
								if t < 0 then t = 0 elseif t > 1 then t = 1 end
								q = p - (a + b * t)
							else
								q = p - a
							end
							local q2 = vector.dot(q, q)
							if q2 < capR2[k] and q2 > 1e-12 then
								local ql = math.sqrt(q2)
								p += q * ((capR[k] - ql) / ql)
							end
						end
					end
				end

				if hasEl then
					local rel = p - elPos
					local u = vector.dot(rel, elAx) * elIRx
					local v = vector.dot(rel, elAy) * elIRy
					local w = vector.dot(rel, elAz) * elIRz
					local l2 = u * u + v * v + w * w
					if l2 < 1 and l2 > 1e-12 then
						local l = math.sqrt(l2)
						local g = (1 - l) / l
						p += elAx * (u * g * elRx) + elAy * (v * g * elRy) + elAz * (w * g * elRz)
					end
				end
			end

			local pinP = pos[col]
			local relPin = if hasLag then p - lag - pinP else p - pinP
			if isNeck then
				local over = vector.dot(relPin, sp) - neckLimit
				if over > 0 then p -= sp * over end
			else
				if relPin.y > ceil0 then
					local over = relPin.y - (ceil0 + ceilSlope * math.sqrt(relPin.x * relPin.x + relPin.z * relPin.z))
					if over > 0 then p = vector.create(p.x, p.y - over * ceilK, p.z) end
				end
			end

			if bn == 2 then
				if hasB1 then
					local r1 = p - b1O
					local lz = vector.dot(r1, b1Az)
					if lz < b1MN then
						local gy = (vector.dot(r1, b1Ay) - b1Y0) * b1IC
						if gy >= -1.5 and gy <= b1Ny + 0.5 then
							local gxR = (vector.dot(r1, b1Ax) - b1X0) * b1IC
							local over = if gxR < 0 then -gxR elseif gxR > b1Nx - 1 then gxR - (b1Nx - 1) else 0
							if over * b1C <= 0.22 then
								if gy < 0 then gy = 0 elseif gy > b1Ny - 1.001 then gy = b1Ny - 1.001 end
								local gx = if gxR < 0 then 0 elseif gxR > b1Nx - 1.001 then b1Nx - 1.001 else gxR
								local ix, iy = math.floor(gx), math.floor(gy)
								local fx, fy = gx - ix, gy - iy
								local base = iy * b1Nx + ix + 1
								local z00, z10 = b1Z[base], b1Z[base + 1]
								local z01, z11 = b1Z[base + b1Nx], b1Z[base + b1Nx + 1]
								local need = (z00 + (z10 - z00) * fx) * (1 - fy) + (z01 + (z11 - z01) * fx) * fy + m - over * b1C * 1.6
								if lz < need then p += b1Az * (need - lz) end
							end
						end
					end
				end
				if hasB2 then
					local r2 = p - b2O
					local lz = vector.dot(r2, b2Az)
					if lz < b2MN then
						local gy = (vector.dot(r2, b2Ay) - b2Y0) * b2IC
						if gy >= -1.5 and gy <= b2Ny + 0.5 then
							local gxR = (vector.dot(r2, b2Ax) - b2X0) * b2IC
							local over = if gxR < 0 then -gxR elseif gxR > b2Nx - 1 then gxR - (b2Nx - 1) else 0
							if over * b2C <= 0.22 then
								if gy < 0 then gy = 0 elseif gy > b2Ny - 1.001 then gy = b2Ny - 1.001 end
								local gx = if gxR < 0 then 0 elseif gxR > b2Nx - 1.001 then b2Nx - 1.001 else gxR
								local ix, iy = math.floor(gx), math.floor(gy)
								local fx, fy = gx - ix, gy - iy
								local base = iy * b2Nx + ix + 1
								local z00, z10 = b2Z[base], b2Z[base + 1]
								local z01, z11 = b2Z[base + b2Nx], b2Z[base + b2Nx + 1]
								local need = (z00 + (z10 - z00) * fx) * (1 - fy) + (z01 + (z11 - z01) * fx) * fy + m - over * b2C * 1.6
								if lz < need then p += b2Az * (need - lz) end
							end
						end
					end
				end
			else
				for k = 1, bn do
					local r = p - backO[k]
					local faz = backAz[k]
					local lz = vector.dot(r, faz)
					if lz >= backMaxNeed[k] then continue end
					local invCell = backInvCell[k]
					local ny = backNy[k]
					local gy = (vector.dot(r, backAy[k]) - backY0[k]) * invCell
					if gy < -1.5 or gy > ny + 0.5 then continue end
					local nx = backNx[k]
					local gxRaw = (vector.dot(r, backAx[k]) - backX0[k]) * invCell
					local over = if gxRaw < 0 then -gxRaw elseif gxRaw > nx - 1 then gxRaw - (nx - 1) else 0
					local cell = backCell[k]
					if over * cell > 0.22 then continue end
					if gy < 0 then gy = 0 elseif gy > ny - 1.001 then gy = ny - 1.001 end
					local gx = if gxRaw < 0 then 0 elseif gxRaw > nx - 1.001 then nx - 1.001 else gxRaw
					local ix, iy = math.floor(gx), math.floor(gy)
					local fx, fy = gx - ix, gy - iy
					local zf = backZ[k]
					local base = iy * nx + ix + 1
					local z00, z10 = zf[base], zf[base + 1]
					local z01, z11 = zf[base + nx], zf[base + nx + 1]
					local need = (z00 + (z10 - z00) * fx) * (1 - fy) + (z01 + (z11 - z01) * fx) * fy + m - over * cell * 1.6
					if lz < need then p += faz * (need - lz) end
				end
			end

			if hasGround and p.y < groundMin then
				p = vector.create(p.x, groundMin, p.z)
			end
			if p ~= p0 then
				pos[i] = if hasLag then p - lag else p
				touch[i] = true
			end
		end
	end
end

function CapeCloth:unDimple(k: number)
	if k <= 0 then return end
	local pos, cols, rows = self.pos, self.cols, self.rows
	local dnrm, dlap = self.dnrm, self.dlap
	for c = 1, cols do
		local pi = pos[c]
		local pl = if c > 1 then pos[c - 1] else pi
		local pr = if c < cols then pos[c + 1] else pi
		local n = vector.cross(pos[c + cols] - pi, pr - pl)
		local nl = vector.magnitude(n)
		if nl > 0 then n /= nl else n = vector.zero end
		dnrm[c] = n
		dlap[c] = if c > 1 and c < cols then vector.dot(0.5 * (pl + pr) - pi, n) else 0
	end
	for r = 1, rows - 2 do
		local rowBase = r * cols
		do
			local i = rowBase + 1
			local pi = pos[i]
			local pu, pd = pos[i - cols], pos[i + cols]
			local n = vector.cross(pd - pu, pos[i + 1] - pi)
			local nl = vector.magnitude(n)
			if nl > 0 then n /= nl else n = vector.zero end
			dnrm[i] = n
			dlap[i] = vector.dot(0.5 * (pu + pd) - pi, n)
		end
		for c = 2, cols - 1 do
			local i = rowBase + c
			local pi = pos[i]
			local pl, pr = pos[i - 1], pos[i + 1]
			local pu, pd = pos[i - cols], pos[i + cols]
			local n = vector.cross(pd - pu, pr - pl)
			local nl = vector.magnitude(n)
			if nl > 0 then n /= nl else n = vector.zero end
			dnrm[i] = n
			dlap[i] = vector.dot(0.25 * (pl + pr + pu + pd) - pi, n)
		end
		do
			local i = rowBase + cols
			local pi = pos[i]
			local pu, pd = pos[i - cols], pos[i + cols]
			local n = vector.cross(pd - pu, pi - pos[i - 1])
			local nl = vector.magnitude(n)
			if nl > 0 then n /= nl else n = vector.zero end
			dnrm[i] = n
			dlap[i] = vector.dot(0.5 * (pu + pd) - pi, n)
		end
	end
	do
		local rowBase = (rows - 1) * cols
		for c = 1, cols do
			local i = rowBase + c
			local pi = pos[i]
			local pl = if c > 1 then pos[i - 1] else pi
			local pr = if c < cols then pos[i + 1] else pi
			local n = vector.cross(pi - pos[i - cols], pr - pl)
			local nl = vector.magnitude(n)
			if nl > 0 then n /= nl else n = vector.zero end
			dnrm[i] = n
			dlap[i] = if c > 1 and c < cols then vector.dot(0.5 * (pl + pr) - pi, n) else 0
		end
	end

	local negK = -k
	for r = 1, rows - 2 do
		local rowBase = r * cols
		do
			local i = rowBase + 1
			pos[i] += dnrm[i] * (negK * (0.5 * (dlap[i - cols] + dlap[i + cols]) - dlap[i]))
		end
		for c = 2, cols - 1 do
			local i = rowBase + c
			pos[i] += dnrm[i] * (negK * (0.25 * (dlap[i - 1] + dlap[i + 1] + dlap[i - cols] + dlap[i + cols]) - dlap[i]))
		end
		do
			local i = rowBase + cols
			pos[i] += dnrm[i] * (negK * (0.5 * (dlap[i - cols] + dlap[i + cols]) - dlap[i]))
		end
	end
	do
		local rowBase = (rows - 1) * cols
		for c = 2, cols - 1 do
			local i = rowBase + c
			pos[i] += dnrm[i] * (negK * (0.5 * (dlap[i - 1] + dlap[i + 1]) - dlap[i]))
		end
	end
end

function CapeCloth:solveConstraints()
	local pos, cols, rows = self.pos, self.cols, self.rows
	local weftL, bwL, bwL2 = self.weftL, self.bwL, self.bwL2
	local warpL = self.warpL
	local sh1L, sh2L = self.sh1L, self.sh2L
	local bwpL, bwpL2 = self.bwpL, self.bwpL2
	local batI, batJ, batL, batL2 = self.batI, self.batJ, self.batL, self.batL2
	local thL, thL2 = self.thL, self.thL2

	local warpS, warpC = K.warp[1], K.warp[2]
	local warpSH, warpCH = warpS * 0.5, warpC * 0.5
	local weftSH, weftCH = K.weft[1] * 0.5, self.weftCH
	local shearS, shearC = K.shear[1], K.shear[2]
	local shearSH, shearCH = shearS * 0.5, shearC * 0.5
	local bwCH = K.bendWeft * 0.5
	local bwpC, bwpCH = K.bendWarp, K.bendWarp * 0.5
	local batCH = K.battenK * 0.5
	local cols2 = cols * 2
	local colsM1 = cols - 1
	local colsM2 = cols - 2

	-- Row 0 (pinned)
	for c = 1, cols do
		local pi = pos[c]
		local jw = c + cols
		local dw = pi - pos[jw]
		local lw = vector.magnitude(dw)
		if lw >= 1e-7 then
			local l = warpL[c]
			pos[jw] += dw * ((if lw > l then warpS else warpC) * (1 - l / lw))
		end
		if c < cols then
			local js1 = c + cols + 1
			local ds1 = pi - pos[js1]
			local ls1 = vector.magnitude(ds1)
			if ls1 >= 1e-7 then
				local l = sh1L[c]
				pos[js1] += ds1 * ((if ls1 > l then shearS else shearC) * (1 - l / ls1))
			end
			local js2 = c + cols
			local ds2 = pos[c + 1] - pos[js2]
			local ls2 = vector.magnitude(ds2)
			if ls2 >= 1e-7 then
				local l = sh2L[c]
				pos[js2] += ds2 * ((if ls2 > l then shearS else shearC) * (1 - l / ls2))
			end
		end
		local jb = c + cols2
		local db = pi - pos[jb]
		local lb2 = vector.dot(db, db)
		if lb2 < bwpL2[c] and lb2 >= 1e-14 then
			pos[jb] += db * (bwpC * (1 - bwpL[c] / math.sqrt(lb2)))
		end
	end

	-- Interior rows r = 1 .. rows - 3
	for r = 1, rows - 3 do
		local base = r * cols
		local qBase = r * colsM1
		local wL = weftL[r + 1]
		local bL, bL2 = bwL[r + 1], bwL2[r + 1]
		for c = 1, cols do
			local i = base + c
			local pi = pos[i]
			if c < cols then
				local j = i + 1
				local pj = pos[j]
				local d = pi - pj
				local len = vector.magnitude(d)
				if len >= 1e-7 then
					local corr = d * ((if len > wL then weftSH else weftCH) * (1 - wL / len))
					pi -= corr
					pos[j] = pj + corr
				end
			end
			do
				local j = i + cols
				local pj = pos[j]
				local d = pi - pj
				local len = vector.magnitude(d)
				if len >= 1e-7 then
					local l = warpL[i]
					local corr = d * ((if len > l then warpSH else warpCH) * (1 - l / len))
					pi -= corr
					pos[j] = pj + corr
				end
			end
			if c < cols then
				local q = qBase + c
				local j1 = i + cols + 1
				local pj1 = pos[j1]
				local d1 = pi - pj1
				local len1 = vector.magnitude(d1)
				if len1 >= 1e-7 then
					local l = sh1L[q]
					local corr = d1 * ((if len1 > l then shearSH else shearCH) * (1 - l / len1))
					pi -= corr
					pos[j1] = pj1 + corr
				end
				local i2, j2 = i + 1, i + cols
				local pi2, pj2 = pos[i2], pos[j2]
				local d2 = pi2 - pj2
				local len2 = vector.magnitude(d2)
				if len2 >= 1e-7 then
					local l = sh2L[q]
					local corr = d2 * ((if len2 > l then shearSH else shearCH) * (1 - l / len2))
					pos[i2] = pi2 - corr
					pos[j2] = pj2 + corr
				end
			end
			if c <= colsM2 then
				local j = i + 2
				local pj = pos[j]
				local d = pi - pj
				local len2 = vector.dot(d, d)
				if len2 < bL2 and len2 >= 1e-14 then
					local corr = d * (bwCH * (1 - bL / math.sqrt(len2)))
					pi -= corr
					pos[j] = pj + corr
				end
			end
			do
				local j = i + cols2
				local pj = pos[j]
				local d = pi - pj
				local len2 = vector.dot(d, d)
				if len2 < bwpL2[i] and len2 >= 1e-14 then
					local corr = d * (bwpCH * (1 - bwpL[i] / math.sqrt(len2)))
					pi -= corr
					pos[j] = pj + corr
				end
			end
			pos[i] = pi
		end
	end

	-- Row rows - 2
	do
		local r = rows - 2
		local base = r * cols
		local qBase = r * colsM1
		local wL = weftL[r + 1]
		local bL, bL2 = bwL[r + 1], bwL2[r + 1]
		for c = 1, cols do
			local i = base + c
			local pi = pos[i]
			if c < cols then
				local j = i + 1
				local pj = pos[j]
				local d = pi - pj
				local len = vector.magnitude(d)
				if len >= 1e-7 then
					local corr = d * ((if len > wL then weftSH else weftCH) * (1 - wL / len))
					pi -= corr
					pos[j] = pj + corr
				end
			end
			do
				local j = i + cols
				local pj = pos[j]
				local d = pi - pj
				local len = vector.magnitude(d)
				if len >= 1e-7 then
					local l = warpL[i]
					local corr = d * ((if len > l then warpSH else warpCH) * (1 - l / len))
					pi -= corr
					pos[j] = pj + corr
				end
			end
			if c < cols then
				local q = qBase + c
				local j1 = i + cols + 1
				local pj1 = pos[j1]
				local d1 = pi - pj1
				local len1 = vector.magnitude(d1)
				if len1 >= 1e-7 then
					local l = sh1L[q]
					local corr = d1 * ((if len1 > l then shearSH else shearCH) * (1 - l / len1))
					pi -= corr
					pos[j1] = pj1 + corr
				end
				local i2, j2 = i + 1, i + cols
				local pi2, pj2 = pos[i2], pos[j2]
				local d2 = pi2 - pj2
				local len2 = vector.magnitude(d2)
				if len2 >= 1e-7 then
					local l = sh2L[q]
					local corr = d2 * ((if len2 > l then shearSH else shearCH) * (1 - l / len2))
					pos[i2] = pi2 - corr
					pos[j2] = pj2 + corr
				end
			end
			if c <= colsM2 then
				local j = i + 2
				local pj = pos[j]
				local d = pi - pj
				local len2 = vector.dot(d, d)
				if len2 < bL2 and len2 >= 1e-14 then
					local corr = d * (bwCH * (1 - bL / math.sqrt(len2)))
					pi -= corr
					pos[j] = pj + corr
				end
			end
			pos[i] = pi
		end
	end

	-- Last row rows - 1
	do
		local r = rows - 1
		local base = r * cols
		local wL = weftL[r + 1]
		local bL, bL2 = bwL[r + 1], bwL2[r + 1]
		for c = 1, cols do
			local i = base + c
			local pi = pos[i]
			if c < cols then
				local j = i + 1
				local pj = pos[j]
				local d = pi - pj
				local len = vector.magnitude(d)
				if len >= 1e-7 then
					local corr = d * ((if len > wL then weftSH else weftCH) * (1 - wL / len))
					pi -= corr
					pos[j] = pj + corr
				end
			end
			if c <= colsM2 then
				local j = i + 2
				local pj = pos[j]
				local d = pi - pj
				local len2 = vector.dot(d, d)
				if len2 < bL2 and len2 >= 1e-14 then
					local corr = d * (bwCH * (1 - bL / math.sqrt(len2)))
					pi -= corr
					pos[j] = pj + corr
				end
			end
			pos[i] = pi
		end
	end

	-- Battens + Tethers per row r = 1 .. rows - 1
	local bk, tk = 0, 0
	for r = 1, rows - 1 do
		for _ = 1, 7 do
			bk += 1
			local i, j = batI[bk], batJ[bk]
			local pi, pj = pos[i], pos[j]
			local diff = pi - pj
			local len2 = vector.dot(diff, diff)
			if len2 < batL2[bk] and len2 >= 1e-14 then
				local corr = diff * (batCH * (1 - batL[bk] / math.sqrt(len2)))
				pos[i] = pi - corr
				pos[j] = pj + corr
			end
		end
		if r > 1 then
			local base = r * cols
			for c = 1, cols do
				tk += 1
				local j = base + c
				local diff = pos[c] - pos[j]
				local len2 = vector.dot(diff, diff)
				if len2 > thL2[tk] then
					pos[j] += diff * (1 - thL[tk] / math.sqrt(len2))
				end
			end
		end
	end
end

function CapeCloth:reset(d)
	self.lag = vector.zero
	local ac, right, up, back = d.ac, d.right, d.up, d.back
	local relV = d.vel - d.frameVel
	local pos, prev, vel, hang = self.pos, self.prev, self.vel, self.hang
	for i = 1, self.n do
		local h = hang[i]
		local p = ac + right * h.x + up * h.y + back * h.z
		pos[i], prev[i], vel[i] = p, p, relV
	end
	self:prepColliders(d)
	self.spine = vector.create(0, 1, 0)
	self:collideAll(d)
	for i = self.cols + 1, self.n do prev[i] = pos[i] end
	self.anchorPrev[1], self.anchorPrev[2], self.anchorPrev[3] = d.al, ac, d.ar
	self.pinTo[1], self.pinTo[2], self.pinTo[3] = d.al, ac, d.ar
	self.velPrev = d.vel
	self.accLat = vector.zero
	self.vyLP = d.vel.y
	self.accY = 0
	self.spread = 0
	self.seenTime = d.time
	self.owed = 0
	self.wasFlat = false
	self.initialised = true
end

function CapeCloth:restLengths(d)
	local rows, cols = self.rows, self.cols
	local rowS, rowK = self.rowS, self.rowK
	local pinned = vector.magnitude(d.ar - d.al) / K.widthTop
	local gather = if pinned < 1 then pinned else 1
	local spread = self.spread
	local flatSpread = spread < 1e-6
	for r = 1, rows do
		local v = (r - 1) / (rows - 1)
		rowS[r] = 1 + spread * K.glideSpread * v
		rowK[r] = gather + (1 - gather) * smooth(0, 0.3, v)
	end
	local o = self.open
	self.weftCH = (K.weftSlack + (K.weft[2] - K.weftSlack) * o) * 0.5
	local b1 = K.battenRest[1] + (K.batten[1] - K.battenRest[1]) * o
	local b2 = K.battenRest[2] + (K.batten[2] - K.battenRest[2]) * o
	local b3 = K.battenRest[3] + (K.batten[3] - K.battenRest[3]) * o
	local batR, batS, batL0, batL, batL2 = self.batR, self.batS, self.batL0, self.batL, self.batL2

	if flatSpread then
		if not self.wasFlat then
			local weftL0, weftL, bwL, bwL2 = self.weftL0, self.weftL, self.bwL, self.bwL2
			for r = 2, rows do
				local L = weftL0[r]
				weftL[r], bwL[r], bwL2[r] = L, L * 2, (L * 2) ^ 2
			end
			table.move(self.warpL0, 1, #self.warpL0, 1, self.warpL)
			table.move(self.sh1L0, 1, #self.sh1L0, 1, self.sh1L)
			table.move(self.sh2L0, 1, #self.sh2L0, 1, self.sh2L)
			local bwpL0, bwpL, bwpL2 = self.bwpL0, self.bwpL, self.bwpL2
			for i = 1, #bwpL0 do local L = bwpL0[i]; bwpL[i], bwpL2[i] = L, L * L end
			local thL0, thL, thL2, slack = self.thL0, self.thL, self.thL2, K.tetherSlack
			for k = 1, #thL0 do local L = thL0[k] * slack; thL[k], thL2[k] = L, L * L end
			self.wasFlat = true
		end
		for k = 1, self.batN do
			local si = batS[k]
			local bat = if si == 1 then b1 elseif si == 2 then b2 else b3
			local L = batL0[k] * rowK[batR[k]] * bat
			batL[k], batL2[k] = L, L * L
		end
	else
		self.wasFlat = false
		local weftDu, weftL, bwL, bwL2 = self.weftDu, self.weftL, self.bwL, self.bwL2
		for r = 2, rows do
			local L = weftDu[r] * rowS[r]
			weftL[r], bwL[r], bwL2[r] = L, L * 2, (L * 2) ^ 2
		end
		local warpDu, warpDv, warpL = self.warpDu, self.warpDv, self.warpL
		for r = 0, rows - 2 do
			local s = 0.5 * (rowS[r + 2] + rowS[r + 1])
			local base = r * cols
			for c = 1, cols do
				local i = base + c
				local u, v = warpDu[i] * s, warpDv[i]
				warpL[i] = math.sqrt(u * u + v * v)
			end
		end
		local sh1Du, sh1Dv, sh1L, sh2Du, sh2Dv, sh2L = self.sh1Du, self.sh1Dv, self.sh1L, self.sh2Du, self.sh2Dv, self.sh2L
		for r = 0, rows - 2 do
			local s = 0.5 * (rowS[r + 2] + rowS[r + 1])
			local qBase = r * (cols - 1)
			for c = 1, cols - 1 do
				local q = qBase + c
				local u1, v1 = sh1Du[q] * s, sh1Dv[q]
				sh1L[q] = math.sqrt(u1 * u1 + v1 * v1)
				local u2, v2 = sh2Du[q] * s, sh2Dv[q]
				sh2L[q] = math.sqrt(u2 * u2 + v2 * v2)
			end
		end
		local bwpDu, bwpDv, bwpL, bwpL2 = self.bwpDu, self.bwpDv, self.bwpL, self.bwpL2
		for r = 0, rows - 3 do
			local s = 0.5 * (rowS[r + 3] + rowS[r + 1])
			local base = r * cols
			for c = 1, cols do
				local i = base + c
				local u, v = bwpDu[i] * s, bwpDv[i]
				local L2 = u * u + v * v
				bwpL[i], bwpL2[i] = math.sqrt(L2), L2
			end
		end
		local batDu = self.batDu
		for k = 1, self.batN do
			local r = batR[k]
			local si = batS[k]
			local bat = if si == 1 then b1 elseif si == 2 then b2 else b3
			local L = batDu[k] * rowS[r] * rowK[r] * bat
			batL[k], batL2[k] = L, L * L
		end
		local thDu, thDv, thX, thL, thL2, slack = self.thDu, self.thDv, self.thX, self.thL, self.thL2, K.tetherSlack
		for r = 3, rows do
			local s = rowS[r]
			local kBase = (r - 3) * cols
			for c = 1, cols do
				local k = kBase + c
				local u, v = thDu[k] * s + thX[k] * (s - 1), thDv[k]
				local L = math.sqrt(u * u + v * v) * slack
				thL[k], thL2[k] = L, L * L
			end
		end
	end
end

-- Keep the solver in a small, translating coordinate system while retaining
-- inertial velocities. A fixed origin would lose millimetres late in Endless.
function CapeCloth:rebase(offset: vector, time: number, remaining: number)
	-- Use the time covered by this displacement, including fractional ticks.
	-- The animation clock can run ahead when the render loop stalls.
	self.seenTime, self.owed = time, remaining
	local pos, prev, anchors = self.pos, self.prev, self.anchorPrev
	for i = 1, self.n do
		pos[i] += offset
		prev[i] += offset
	end
	for i = 1, 3 do anchors[i] += offset end
end

function CapeCloth:step(d, dt: number)
	if not self.initialised then self:reset(d) end
	local subs, iters = K.substeps, K.iterations
	local h = dt / subs
	local invH = 1 / h
	local pos, prev, vel, acc = self.pos, self.prev, self.vel, self.acc
	local n, cols, rows = self.n, self.cols, self.rows
	local shelter, touch = self.shelter, self.touch
	local dVel = d.vel
	local rv = dVel - d.frameVel

	if d.time ~= self.seenTime then
		local span = d.time - self.seenTime
		self.owed = if span > 0 and span < 0.25 then self.owed + (if span < 0.05 then span else 0.05) else dt
		self.seenTime = d.time
	end
	local owed = math.clamp(self.owed - dt, 0, 4 * dt)
	self.owed = owed
	local lag = rv * owed
	self.lag = lag
	local pinTo, anchorPrev = self.pinTo, self.anchorPrev
	pinTo[1] = d.al - lag
	pinTo[2] = d.ac - lag
	pinTo[3] = d.ar - lag
	local jump = pinTo[2] - anchorPrev[2] - rv * dt
	if vector.dot(jump, jump) > 0.64 then
		for i = 1, n do pos[i] += jump; prev[i] += jump end
		anchorPrev[1] += jump; anchorPrev[2] += jump; anchorPrev[3] += jump
		self.velPrev = dVel
	end

	local velPrev = self.velPrev
	local ax, az = (dVel.x - velPrev.x) / dt, (dVel.z - velPrev.z) / dt
	local vyStep = dVel.y - velPrev.y
	self.velPrev = dVel
	local sp = math.sqrt(dVel.x * dVel.x + dVel.z * dVel.z)
	local lx, lz = 0, 0
	if sp > 1.5 and ax * ax + az * az < 14400 then
		local fx, fz = dVel.x / sp, dVel.z / sp
		local along = ax * fx + az * fz
		lx, lz = ax - along * fx, az - along * fz
	end
	local kf = 1 - math.exp(-dt / K.sweepLag)
	local accLat = self.accLat
	accLat = vector.create(accLat.x + (lx - accLat.x) * kf, 0, accLat.z + (lz - accLat.z) * kf)
	self.accLat = accLat
	self.vyLP += (dVel.y - self.vyLP) * (1 - math.exp(-dt / 0.7))
	local ay = math.clamp(vyStep / dt, -40, 60)
	self.accY += (ay - self.accY) * (1 - math.exp(-dt / 0.05))

	local U0 = d.speed
	local lively = (1 - 0.5 * d.tuck) * (if d.still > 0 then 0.35 else 1)
	local spent = if d.glide > 0 and d.chargeLeft < 0.2 then 1 else 0
	local f1 = math.min(K.f1[3], K.f1[1] + K.f1[2] * U0)
	local f3 = math.min(K.f3[3], K.f3[1] + K.f3[2] * U0) + spent * 5.5 + d.grind * 3
	local ph1 = (self.ph1 + TAU * f1 * dt) % TAU
	local ph2 = (self.ph2 + TAU * (f1 * 1.62 + 0.25) * dt) % TAU
	local ph3 = (self.ph3 + TAU * f3 * dt) % TAU
	local phM = (self.phM + TAU * 0.41 * dt) % (TAU * 64)
	local phG = (self.phG + dt) % 4096
	self.ph1, self.ph2, self.ph3, self.phM, self.phG = ph1, ph2, ph3, phM, phG

	local gust = 1 + 0.24 * math.sin(phG * 1.13) + 0.14 * math.sin(phG * 2.71 + 1.1)
	local openT = math.max(d.glide * (if d.chargeLeft < 0.15 then d.chargeLeft / 0.15 else 1), 0.5 * d.updraft)
	self.spread += (openT - self.spread) * (1 - math.exp(-dt / (if openT > self.spread then 0.16 else 0.3)))
	self:restLengths(d)

	local hx0, hz0 = -dVel.x, -dVel.z
	local hy = math.clamp(K.jumpGain * (self.vyLP - dVel.y), K.jumpWind[1], K.jumpWind[2]) + d.updraft * 6
	local mA = (K.meander * math.sin(phM) + 0.5 * K.meander * math.sin(phM * 2.63 + 0.8)) * (1 - 0.6 * d.glide)
	local cm, sm = math.cos(mA), math.sin(mA)
	local hx, hz = hx0 * cm - hz0 * sm, hx0 * sm + hz0 * cm
	local windVec = d.wind
	local wx, wy, wz = windVec.x, windVec.y, windVec.z

	local function flowOf(k: number)
		local x, y, z = wx + hx * k, wy + hy * k, wz + hz * k
		local U = math.sqrt(x * x + y * y + z * z)
		local e = U * U / (U + K.flowKnee)
		local Ue = K.flowCap * (1 - math.exp(-e / K.flowCap))
		local s = if U > 1e-5 then Ue / U else 0
		return vector.create(x * s, y * s, z * s), Ue
	end
	local near, UeNear = flowOf(K.wake)
	local far, UeFar = flowOf(1)
	local sx, sz = -K.sweep * accLat.x, -K.sweep * accLat.z
	local sl = math.sqrt(sx * sx + sz * sz)
	local cap = K.sweepMax * UeFar + 0.5
	if sl > cap then local sc = cap / sl; sx *= sc; sz *= sc end
	local sweepVec = vector.create(sx, 0, sz)
	near += sweepVec * 0.6
	far += sweepVec

	self.energy += (math.min(1, UeFar / K.flowCap) * lively - self.energy) * math.min(1, dt * 6)
	self.open = math.max(smooth(K.openAt[1], K.openAt[2], self.energy), self.spread)

	local tA = d.torsoA - lag
	local tB = d.torsoB - lag
	local tSeg = tB - tA
	local tl2 = vector.dot(tSeg, tSeg)
	local invTl2 = if tl2 > 1e-9 then 1 / tl2 else 0
	local wNear, wFar = K.wakeNear, K.wakeFar
	for i = 1, n do
		local p = pos[i] - tA
		local t = if invTl2 > 0 then math.clamp(vector.dot(p, tSeg) * invTl2, 0, 1) else 0
		shelter[i] = smooth(wNear, wFar, vector.magnitude(p - tSeg * t))
	end

	local a1, a2 = K.s1.amp * gust * lively, K.s2.amp * gust * lively
	local a3 = K.flutter.amp * lively * (0.35 + 0.65 * math.min(1, U0 / 16)) * (1 + spent + 0.8 * d.grind)
	local cam = K.camber * (1 + 0.9 * d.glide + 0.6 * d.updraft) * (0.9 + 0.1 * gust)
	local lift = K.lift + K.glideLift * math.max(d.glide, d.updraft) - 0.06 * d.tuck
	local taut = 1 - 0.35 * self.spread
	local c1 = taut * a1 * math.cos(ph1)
	local s1 = taut * a1 * math.sin(ph1)
	local c2 = taut * a2 * math.cos(ph2)
	local s2 = taut * a2 * math.sin(ph2)
	local c3 = a3 * math.cos(ph3)
	local s3 = a3 * math.sin(ph3)
	local qES1, qEC1, qES2, qEC2, qFS3, qFC3, qStatic, qWave =
		self.qES1, self.qEC1, self.qES2, self.qEC2, self.qFS3, self.qFC3, self.qStatic, self.qWave
	for k = 1, #qWave do
		qWave[k] = qES1[k] * c1 - qEC1[k] * s1 + qES2[k] * c2 - qEC2[k] * s2 + qFS3[k] * c3 - qFC3[k] * s3 + cam * qStatic[k] + lift
	end

	local gravityVec = vector.create(0, -9.81 * (if d.still > 0 then 1.2 else 1) + K.vertFollow * self.accY, 0)
	self.ceilSlope = K.ceil[2] + K.ceilLift * math.max(d.glide, d.updraft)
	local spVec = d.torsoB - d.torsoA
	local spL = vector.magnitude(spVec)
	self.spine = if spL > 1e-6 then spVec / spL else vector.create(0, 1, 0)

	local damp = 1 - K.damping
	local matchW = if d.glide > 0 then K.glideMatch * self.spread else 0
	local matchMax = K.matchSpeed * h
	self:prepColliders(d)

	local qInv2Area, triW = self.qInv2Area, self.triW
	local df = far - near
	local nearPlusRv = near + rv
	local dUe = UeFar - UeNear
	local third = 1 / 3
	local breathe = K.breathe
	local dragFloor = K.dragFloor
	local skinDrag = K.skinDrag
	local maxAccel = K.maxAccel
	local dimpleK = K.dimple[1] + (K.dimple[2] - K.dimple[1]) * self.open
	local contactKeep = K.contactKeep
	local b0, b1, b2 = self.b0, self.b1, self.b2
	local pinL, pinC, pinR = pinTo[1], pinTo[2], pinTo[3]
	local prvL, prvC, prvR = anchorPrev[1], anchorPrev[2], anchorPrev[3]
	local pinCtrl = 2 * pinC - 0.5 * (pinL + pinR)
	local prvCtrl = 2 * prvC - 0.5 * (prvL + prvR)
	local hasRv = rv ~= vector.zero
	local colsM1 = cols - 1

	for sStep = 1, subs do
		local kPin = sStep / subs
		for i = 1, n do acc[i] = vector.zero end

		local qIdx = 0
		for r = 0, rows - 2 do
			local rowBase = r * cols
			for c = 1, colsM1 do
				qIdx += 1
				local i0, i1 = rowBase + c, rowBase + c + 1
				local i2, i3 = i0 + cols, i0 + cols + 1
				local wave = qWave[qIdx]
				local inv2Rest = qInv2Area[qIdx]
				local p0, p1, p2, p3 = pos[i0], pos[i1], pos[i2], pos[i3]
				local v0, v1, v2, v3 = vel[i0], vel[i1], vel[i2], vel[i3]
				local s0, s1, s2, s3 = shelter[i0], shelter[i1], shelter[i2], shelter[i3]

				local n0 = vector.cross(p2 - p0, p1 - p0)
				local nl0 = vector.magnitude(n0)
				if nl0 >= 1e-9 then
					n0 /= nl0
					local ratio = nl0 * inv2Rest
					if ratio > 1.5 then ratio = 1.5 end
					local sh = (s0 + s2 + s1) * third
					local vRel = nearPlusRv + df * sh - (v0 + v2 + v1) * third
					local flowN = vector.dot(vRel, n0)
					local vn = flowN + wave * (UeNear + dUe * sh + breathe)
					local f = ratio * vn * (math.abs(vn) + dragFloor)
					local tVec = vRel - n0 * flowN
					local ft = ratio * skinDrag * (vector.magnitude(tVec) + dragFloor)
					local g = n0 * f + tVec * ft
					acc[i0] += g; acc[i2] += g; acc[i1] += g
				end

				local n1 = vector.cross(p2 - p1, p3 - p1)
				local nl1 = vector.magnitude(n1)
				if nl1 >= 1e-9 then
					n1 /= nl1
					local ratio = nl1 * inv2Rest
					if ratio > 1.5 then ratio = 1.5 end
					local sh = (s1 + s2 + s3) * third
					local vRel = nearPlusRv + df * sh - (v1 + v2 + v3) * third
					local flowN = vector.dot(vRel, n1)
					local vn = flowN + wave * (UeNear + dUe * sh + breathe)
					local f = ratio * vn * (math.abs(vn) + dragFloor)
					local tVec = vRel - n1 * flowN
					local ft = ratio * skinDrag * (vector.magnitude(tVec) + dragFloor)
					local g = n1 * f + tVec * ft
					acc[i1] += g; acc[i2] += g; acc[i3] += g
				end
			end
		end

		for i = 1, cols do prev[i] = pos[i]; touch[i] = false end
		local gravH = gravityVec * h
		if hasRv then
			for i = cols + 1, n do
				local p = pos[i]
				prev[i] = p; touch[i] = false
				local a = acc[i] * triW[i]
				local al = vector.magnitude(a)
				if al > maxAccel then a *= (maxAccel / al) end
				local v = rv + (vel[i] - rv) * damp + a * h + gravH
				vel[i] = v
				pos[i] = p + v * h
			end
		else
			for i = cols + 1, n do
				local p = pos[i]
				prev[i] = p; touch[i] = false
				local a = acc[i] * triW[i]
				local al = vector.magnitude(a)
				if al > maxAccel then a *= (maxAccel / al) end
				local v = vel[i] * damp + a * h + gravH
				vel[i] = v
				pos[i] = p + v * h
			end
		end

		local cL = prvL + (pinL - prvL) * kPin
		local cC = prvCtrl + (pinCtrl - prvCtrl) * kPin
		local cR = prvR + (pinR - prvR) * kPin
		for c = 1, cols do pos[c] = cL * b0[c] + cC * b1[c] + cR * b2[c] end

		if matchW > 0 then
			local pose = self.wing
			local c0 = pos[bit32.rshift(cols, 1) + 1]
			local dR, dU, dB = d.right, d.up, d.back
			for i = cols + 1, n do
				local w = pose[i]
				local mVec = (c0 + dR * w.x + dU * w.y + dB * w.z - pos[i]) * matchW
				local ml = vector.magnitude(mVec)
				if ml > matchMax then mVec *= (matchMax / ml) end
				pos[i] += mVec
			end
		end

		for it = 1, iters do
			self:solveConstraints()
			if it == iters then self:unDimple(dimpleK) end
			self:collideAll(d)
		end

		local vMax = 45
		if hasRv then
			for i = 1, cols do
				local v = (pos[i] - prev[i]) * invH - rv
				local vl = vector.magnitude(v)
				if vl ~= vl then self:reset(d); return end
				local keep = if vl > vMax then vMax / vl else 1
				vel[i] = v * keep + rv
			end
			for i = cols + 1, n do
				local v = (pos[i] - prev[i]) * invH - rv
				local vl = vector.magnitude(v)
				if vl ~= vl then self:reset(d); return end
				local keep = if touch[i] then contactKeep else 1
				if vl * keep > vMax then keep = vMax / vl end
				vel[i] = v * keep + rv
			end
		else
			for i = 1, cols do
				local v = (pos[i] - prev[i]) * invH
				local vl = vector.magnitude(v)
				if vl ~= vl then self:reset(d); return end
				vel[i] = if vl > vMax then v * (vMax / vl) else v
			end
			for i = cols + 1, n do
				local v = (pos[i] - prev[i]) * invH
				local vl = vector.magnitude(v)
				if vl ~= vl then self:reset(d); return end
				local keep = if touch[i] then contactKeep else 1
				if vl * keep > vMax then keep = vMax / vl end
				vel[i] = if keep < 1 then v * keep else v
			end
		end
	end

	anchorPrev[1], anchorPrev[2], anchorPrev[3] = pinTo[1], pinTo[2], pinTo[3]
end

return CapeCloth
