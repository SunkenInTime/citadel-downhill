--!optimize 2
-- Compare each simulated cloth particle with the web solver emitted by TSTL.
local ClothMod = require("./generated/Engine/sim/cape/ClothSim")
local Compat = require("./generated/Engine/Compat")
local new = require("./generated/Engine/lualib_bundle").__TS__New

local CapeCloth = require("./CapeCloth")

local function makeBack(nx, ny, oy)
	local z = Compat.dense(nx * ny)
	for i = 0, nx * ny - 1 do
		z[i] = 0.08 + 0.025 * math.sin(i * 0.37)
	end
	return {
		o = { 0, oy, 0 }, ax = { 1, 0, 0 }, ay = { 0, 1, 0 }, az = { 0, 0, 1 },
		x0 = -0.22, y0 = -0.25, cell = 0.04, nx = nx, ny = ny, z = z,
	}
end

local b1o, b2o = makeBack(12, 13, 1.05), makeBack(11, 10, 0.85)
local function makeBackV(b)
	return {
		o = vector.create(b.o[1], b.o[2], b.o[3]),
		ax = vector.create(b.ax[1], b.ax[2], b.ax[3]),
		ay = vector.create(b.ay[1], b.ay[2], b.ay[3]),
		az = vector.create(b.az[1], b.az[2], b.az[3]),
		x0 = b.x0, y0 = b.y0, cell = b.cell, nx = b.nx, ny = b.ny, z = b.z,
	}
end

local d1 = {
	al = { -0.14, 1.38, 0.04 }, ac = { 0, 1.40, 0.06 }, ar = { 0.14, 1.38, 0.04 },
	right = { 1, 0, 0 }, up = { 0, 1, 0 }, back = { 0, 0, 1 },
	wind = { 4.2, 0.5, 0.3 }, vel = { 0, -2.5, -24.0 }, frameVel = { 0, -2.5, -24.0 },
	torsoA = { 0, 0.95, 0.0 }, torsoB = { 0, 1.65, -0.1 }, torsoR = 0.16,
	groundY = -1.0, speed = 24.0, tuck = 0, grind = 0, updraft = 0, still = 0,
	chargeLeft = 1, glide = 0, time = 0,
	backs = { b1o, b2o }, capsules = {}, capsuleCount = 4, ellipsoids = {}, ellipsoidCount = 1,
}
local caps = {
	{ 0, 1.78, -0.12, 0, 1.78, -0.12, 0.15 },
	{ -0.2, 1.35, 0.0, -0.24, 1.12, -0.35, 0.055 },
	{ 0.2, 1.35, 0.0, 0.24, 1.12, -0.35, 0.055 },
	{ 0, 0.95, 0.2, 0, 0.95, 0.54, 0.075 },
}
for i = 1, 4 do local k = (i - 1) * 7; for j = 1, 7 do d1.capsules[k + j - 1] = caps[i][j] end end
local ell = { 0, 0.35, 0.52, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0.07, 0.37, 0.37 }
for j = 1, 15 do d1.ellipsoids[j - 1] = ell[j] end

local d2 = {
	al = vector.create(-0.14, 1.38, 0.04), ac = vector.create(0, 1.40, 0.06), ar = vector.create(0.14, 1.38, 0.04),
	right = vector.create(1, 0, 0), up = vector.create(0, 1, 0), back = vector.create(0, 0, 1),
	wind = vector.create(4.2, 0.5, 0.3), vel = vector.create(0, -2.5, -24.0), frameVel = vector.create(0, -2.5, -24.0),
	torsoA = vector.create(0, 0.95, 0.0), torsoB = vector.create(0, 1.65, -0.1), torsoR = 0.16,
	groundY = -1.0, speed = 24.0, tuck = 0, grind = 0, updraft = 0, still = 0,
	chargeLeft = 1, glide = 0, time = 0,
	backs = { makeBackV(b1o), makeBackV(b2o) },
	capA = { vector.create(0,1.78,-0.12), vector.create(-0.2,1.35,0), vector.create(0.2,1.35,0), vector.create(0,0.95,0.2) },
	capB = { vector.create(0,1.78,-0.12), vector.create(-0.24,1.12,-0.35), vector.create(0.24,1.12,-0.35), vector.create(0,0.95,0.54) },
	capR = { 0.15, 0.055, 0.055, 0.075 }, capsuleCount = 4,
	elPos = vector.create(0,0.35,0.52), elAx = vector.create(1,0,0), elAy = vector.create(0,1,0), elAz = vector.create(0,0,1),
	elRx = 0.07, elRy = 0.37, elRz = 0.37, ellipsoidCount = 1,
}

local orig = new(ClothMod.ClothSim)
local fast = CapeCloth.new()
orig:reset(d1)
fast:reset(d2)

local dt = 1 / 120
local scenarios = {
	{ name = "fast_downhill", steps = 100, fn = function(t)
		local vx = 3 * math.sin(t * 2.5)
		d1.vel[1], d1.frameVel[1] = vx, vx
		d2.vel = vector.create(vx, -2.5, -24); d2.frameVel = d2.vel
		d1.glide, d2.glide, d1.still, d2.still, d1.groundY, d2.groundY = 0, 0, 0, 0, -1, -1
	end },
	{ name = "glide_updraft", steps = 80, fn = function(t)
		d1.glide, d2.glide, d1.updraft, d2.updraft = 1, 1, 1, 1
		d1.vel[1], d1.vel[2], d1.vel[3] = 0, 2.0, -28
		d1.frameVel[1], d1.frameVel[2], d1.frameVel[3] = 0, 2.0, -28
		d2.vel = vector.create(0, 2.0, -28); d2.frameVel = d2.vel
	end },
	{ name = "still_wheel_ground_collision", steps = 80, fn = function(t)
		d1.glide, d2.glide, d1.updraft, d2.updraft = 0, 0, 0, 0
		d1.still, d2.still, d1.speed, d2.speed = 1, 1, 0, 0
		d1.wind = { 0.2, 0.05, 0.05 }; d2.wind = vector.create(0.2, 0.05, 0.05)
		d1.vel = { 0, 0, 0 }; d1.frameVel = d1.vel
		d2.vel = vector.zero; d2.frameVel = vector.zero
		d1.groundY, d2.groundY = 0.45, 0.45 -- forces ground & rear wheel & saddle collisions!
	end },
}

local timeAcc = 0
for _,sc in scenarios do
	local maxErr=0
	for _=1,sc.steps do
		timeAcc+=dt
		d1.time,d2.time=timeAcc,timeAcc
		sc.fn(timeAcc)
		orig:step(d1,dt)
		fast:step(d2,dt)
		for i=1,fast.n do
			local k=(i-1)*3
			local ref=vector.create(orig.pos[k],orig.pos[k+1],orig.pos[k+2])
			local err=vector.magnitude(ref-fast.pos[i])
			assert(err<0.0005,"Cloth diverged at "..sc.name.." particle "..i.." by "..err.." m")
			maxErr=math.max(maxErr,err)
		end
	end
	print(string.format("Cape  %-30s  max error %.8f m",sc.name,maxErr))
end
