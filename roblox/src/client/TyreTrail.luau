--!native
--!optimize 2
-- One contact path feeds the soft tread, the sharp leaves beside the
-- wheel and the coarser wind grid. Keep the sampling distance fixed, so
-- a dropped frame doesn't leave a dotted line on a fast downhill run.
local engine = game:GetService("ReplicatedStorage").Engine
local wheel = require(engine.render.objects.Particles)
local palette = require(engine.config.look).MEADOW
local Field = require(script.Parent.Field)
local Trail = { steps = 13 }
Trail.__index = Trail
local spacing = 0.39

function Trail.new() return setmetatable({ marks = {}, power = 0, touching = false }, Trail) end

local function stamp(meadow, x, z, power, t)
	local ix, iz = math.floor(x), math.floor(z)
	for u = ix, ix + 1 do
		local dx2 = (u - x) ^ 2
		for v = iz, iz + 1 do
			local d2 = dx2 + (v - z) ^ 2
			if d2 >= 0.49 then continue end
			local key = u * 1048576 + v
			local stampTime = t + palette.trailRecover * math.min(1, power * 1.6) * (1 - math.sqrt(d2))
			if not meadow.track[key] or meadow.track[key] < stampTime then meadow.track[key] = stampTime end
			meadow.trackMinZ = math.min(meadow.trackMinZ, v)
			meadow.trackMaxZ = math.max(meadow.trackMaxZ, v)
			meadow.hasTrack = true
		end
	end
end

function Trail:update(meadow, rider, s, t, reset)
	if reset then
		table.clear(self.marks)
		self.touching = false
		table.clear(meadow.track)
		meadow.hasTrack = false
		meadow.trackMinZ, meadow.trackMaxZ = math.huge, -math.huge
	end
	local point = wheel:rearContact(s.x, s.z, s.heading, s.driftAngle)
	local x, z = point[1], point[2]
	self.x, self.z = x, z
	self.power = if rider.mode == "ground" then wheel:grassPush(s.speed, s.lean) else 0
	if self.power <= 0.01 then
		self.touching = false
		return
	end
	local hf = meadow.course.hf
	local h = Field.height(hf, hf.h.data, x, z)
	if
		math.abs(h - s.y) > 0.86
		or Field.map(hf, hf.map.data, x, z, 0) < 0.24
		or Field.map(hf, hf.map.data, x, z, 3) > 0.5
	then
		self.power, self.touching = 0, false
		return
	end
	local p = Vector3.new(x, h, z)
	local prev = self.marks[1]
	local diff = if prev then prev.center - p else Vector3.zero
	local dist = diff.Magnitude
	if self.touching and dist < spacing then return end
	local connected = self.touching and dist < 5
	local back = if connected then diff / dist else Vector3.new(math.sin(s.heading), 0, math.cos(s.heading))
	local across = Vector3.yAxis:Cross(back)
	local n = if connected then math.floor(dist / spacing) else 1
	for i = 1, n do
		local center = if connected then prev.center - back * (i * spacing) else p
		local mark = if #self.marks == Trail.steps then table.remove(self.marks) else {}
		mark.center, mark.back, mark.across = center, back, across
		mark.time, mark.power = t, self.power
		mark.bite = math.noise(1.6 * center.X + 3.1, 1.6 * center.Z + 7.7, 0.4)
		table.insert(self.marks, 1, mark)
		stamp(meadow, center.X, center.Z, self.power, t)
	end
	self.touching = true
end

return Trail
