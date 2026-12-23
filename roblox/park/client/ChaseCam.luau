-- The chase camera. Made for a chunky avatar on open, painted ground: it sits above the rider's shoulders and
-- looks down at the road, so the ground fills the lower half of the screen, and it comes CLOSER as you speed up.
-- (The web game's low camera ends up looking at the sky here, with the bike hidden behind the rider's back.)
-- It follows where the bike travels, never its tricks. It never rolls, shakes or bobs. Metres and radians.
local Units = require(game:GetService("ReplicatedStorage").Park.Units)
local Cam = {}
Cam.__index = Cam
local D = math.pi / 180
-- speed, distance behind, height, height it looks at four metres ahead, field of view
local TABLE = {
	{ 0, 4.55, 2.95, 0.67, 58 },
	{ 12, 4.4, 2.87, 0.85, 61 },
	{ 24, 4.12, 2.72, 1.07, 66 },
	{ 36, 3.98, 2.64, 1.23, 70 },
}
local PHONE_FOV = { 60, 62, 66, 68 }
local AHEAD = 4

local function mix(a, b, k) return a + (b - a) * k end
local function smooth(a, b, x) local t = math.clamp((x - a) / (b - a), 0, 1) return t * t * (3 - 2 * t) end
local function wrap(x) return (x + math.pi) % (2 * math.pi) - math.pi end

function Cam.new() return setmetatable({ first = true, kick = 0, v = {} }, Cam) end
function Cam:cut() self.first = true end
--- A short widening of the lens, in degrees. Only for things worth it: a boost, a slam, a perfect pop.
function Cam:punch(amount) self.kick = math.min(3, math.max(self.kick, amount)) end

--- Ease a named value toward `to`, covering most of the way in `tau` seconds.
function Cam:ease(key, to, tau, dt)
	local was = self.v[key]
	local v = if was == nil or self.first then to else to + (was - to) * math.exp(-dt / tau)
	self.v[key] = v
	return v
end

--- `d` is the drawn pose, `s` the physics' state. `view` is the size of the screen, `touch` for a phone.
function Cam:update(cam, d, s, course, dt, touch)
	if self.last and (self.last - Vector3.new(d.x, d.y, d.z)).Magnitude > 12 then self.first = true end
	local here = Vector3.new(d.x, d.y, d.z)
	local mode = s.mode
	local crashed = mode == "bail"
	local aspect = cam.ViewportSize.X / math.max(1, cam.ViewportSize.Y)
	local narrow = 1 - smooth(0.8, 1.4, aspect)
	local speed = self:ease("speed", d.speed, 0.12, dt)

	-- ---- where it wants to be at this speed
	local i = 1
	while i < #TABLE - 1 and speed > TABLE[i + 1][1] do i += 1 end
	local a, b = TABLE[i], TABLE[i + 1]
	local k = math.clamp((speed - a[1]) / (b[1] - a[1]), 0, 1)
	local dist, height, aim, fov = mix(a[2], b[2], k), mix(a[3], b[3], k), mix(a[4], b[4], k), mix(a[5], b[5], k)
	if touch then
		fov = mix(PHONE_FOV[i], PHONE_FOV[i + 1], k)
		dist += 0.15 + narrow * 0.6
		height += 0.2 + narrow * 0.3
		fov += narrow * 4
	end

	-- ---- what the rider is doing
	local predicted = if mode == "air" and s.predLand.valid then s.airT + s.predLand.t else 0
	local flying = mode == "air" and (predicted > 0.6 or s.airT > 0.6)
	local air = self:ease("air", if flying then 1 else 0, if flying then 0.22 else 0.26, dt)
	local slide = self:ease("slide", math.min(1, math.abs(d.driftAngle + d.railYaw) / 0.4), 0.18, dt)
	local tuck = self:ease("tuck", if mode == "air" then 0 else d.tuck, 0.16, dt)
	local down = self:ease("down", if crashed then 1 else 0, 0.3, dt)
	dist += air * 0.3 + slide * 0.12 - tuck * 0.18 + down * 0.6
	height += air * 0.45 + slide * 0.15 - tuck * 0.12
	aim += air * 0.1

	-- ---- which way: behind the way the bike travels, through two lags, so it starts gently and never swings past
	local toward = d.heading + math.clamp(-(d.driftAngle + d.railYaw) * 0.15, -6 * D, 6 * D)
	if self.first then self.lag, self.yaw, self.heading, self.froze = toward, toward, d.heading, 0 end
	self.froze = if crashed then self.froze + dt else 0
	if not crashed or self.froze > 0.35 then
		local off = wrap(toward - self.yaw)
		local rate = (if flying then 9 else mix(13, 17, smooth(8, 24, speed))) * (1 + (off / (14 * D)) ^ 2)
		local step = 1 - math.exp(-rate * dt)
		self.lag = wrap(self.lag + wrap(toward - self.lag) * step)
		self.yaw = wrap(self.yaw + wrap(self.lag - self.yaw) * step)
	end
	local f = Vector3.new(-math.sin(self.yaw), 0, -math.cos(self.yaw))
	local right = Vector3.new(-f.Z, 0, f.X)
	-- Look a little into a held turn: where the bike will be in a quarter of a second.
	local rate = if dt > 0 then math.clamp(wrap(d.heading - self.heading) / dt, -3, 3) else 0
	self.heading = d.heading
	local into = self:ease("into", if flying or crashed then 0 else math.clamp(-math.sin(self:ease("rate", rate, 0.12, dt) * 0.25) * AHEAD, -0.7, 0.7) * (if touch then 0.75 else 1), 0.16, dt)

	-- ---- up and down: follow the climb without lag on a steady slope, and let bumps move the rider instead
	if self.first then self.y, self.vy = d.y, 0
	elseif dt > 0 then
		self.vy += (math.clamp((d.y - self.last.Y) / dt, -40, 40) - self.vy) * (1 - math.exp(-dt / 0.2))
		self.y += self.vy * dt
		self.y += (d.y - self.y) * (1 - math.exp(-dt / 0.14))
	end
	local rise, fall
	if mode == "air" then
		local slope = math.clamp(d.vy / math.max(4, math.sqrt(d.vx * d.vx + d.vz * d.vz)), -0.6, 0.12)
		rise, fall = -slope * dist * 0.6, slope * AHEAD * 0.6
	else
		local ground = course:heightAt(d.x, d.z, d.y + 1)
		local back, front = here - f * dist, here + f * 7
		rise = math.clamp(course:heightAt(back.X, back.Z, d.y + 3) - ground, -0.6 * dist, 0.6 * dist) * 0.75
		fall = math.clamp(course:heightAt(front.X, front.Z, d.y + 3) - ground, -4.2, 4.2) / 7 * AHEAD * 0.75
	end
	rise = self:ease("rise", rise, if mode == "air" then 0.28 else 0.18, dt)
	fall = self:ease("fall", fall, if mode == "air" then 0.28 else 0.18, dt)
	-- Over a crest, lift enough to see what is behind it.
	local crest = 0
	if mode == "ground" and speed > 5 then
		local far = math.clamp(speed * 0.5, 6, 18)
		local p = here + f * far
		local grade = -(d.nx * f.X + d.nz * f.Z) / math.max(0.3, d.ny)
		crest = math.clamp((d.y + grade * far - course:heightAt(p.X, p.Z, d.y + 3)) * 0.3, 0, 0.65)
	end
	crest = self:ease("crest", crest, 0.25, dt)

	-- ---- a landing presses the camera down once and lets it back up
	if self.first then self.dip, self.dipV = 0, 0
	elseif self.mode == "air" and mode ~= "air" and not crashed then
		local w = self.vel
		local hit = math.max(0, -(w.X * d.nx + w.Y * d.ny + w.Z * d.nz))
		self.dipV -= math.clamp((hit - 1.5) * 0.45, 0, 5)
	end
	local n = math.max(1, math.ceil(dt / 0.004))
	for _ = 1, n do
		self.dipV += (-self.dip * 196 - 28 * self.dipV) * dt / n
		self.dip += self.dipV * dt / n
	end

	-- ---- put it together
	local side = self:ease("side", 0.3 * (1 - smooth(1, 8, speed)), 0.3, dt)
	local eye = Vector3.new(d.x, self.y + height + rise + crest + self.dip, d.z) - f * dist + right * side
	-- Clear of the ground itself, and with nothing of the hill between it and the rider.
	local lift = math.max(0, course:heightAt(eye.X, eye.Z, eye.Y + 2) + 0.9 - eye.Y)
	local low = d.y + 0.7
	for q = 1, 5 do
		local t = q / 6
		local ground = course.hf:heightAt(mix(d.x, eye.X, t), mix(d.z, eye.Z, t))
		lift = math.max(lift, low + (ground + 0.25 - low) / t - eye.Y)
	end
	lift = math.min(lift, 6)
	self.lift = if self.first or lift > (self.lift or 0) then mix(self.lift or lift, lift, if self.first then 1 else 1 - math.exp(-dt * 30)) else self:ease("lift", lift, 0.25, dt)
	self.v.lift = self.lift
	eye += Vector3.yAxis * self.lift
	local look = Vector3.new(d.x, self.y + aim + fall + self.lift * 0.35 + self.dip * 0.5, d.z) + f * AHEAD + right * into
	local flat = look - eye
	local run = math.max(0.5, math.sqrt(flat.X * flat.X + flat.Z * flat.Z))
	local pitch = math.atan2(flat.Y, run)
	local half = math.tan(fov * D / 2)
	local function at(up, away, frac) return math.atan2(up - eye.Y, away) + math.atan((frac - 0.5) * 2 * half) end
	-- In the air, tip down until the landing is on screen.
	if air > 0.02 and s.predLand.valid then
		local p = s.predLand
		local want = at(p.y + 0.3, math.max(3, math.sqrt((p.x - eye.X) ^ 2 + (p.z - eye.Z) ^ 2)), 0.74)
		if pitch > want then pitch = mix(pitch, want, air) end
	end
	-- The rider always stays inside their part of the frame.
	pitch = math.clamp(pitch, at(d.y + 0.95, dist, 0.36), at(d.y + 0.95, dist, 0.78))
	pitch = self:ease("pitch", pitch, 0.06, dt)

	-- ---- the lens
	local acc = self:ease("acc", if self.first or dt <= 0 then 0 else math.clamp((d.speed - self.was) / dt, -30, 30), 0.15, dt)
	self.kick *= math.exp(-dt / 0.3)
	fov += tuck * 1.5 + math.clamp(acc * 0.15, 0, 1.5)
	fov = self:ease("fov", fov, if fov > (self.v.fov or fov) then 0.12 else 0.22, dt)

	cam.CameraType = Enum.CameraType.Scriptable
	cam.CFrame = CFrame.new(eye * Units.studs) * CFrame.fromOrientation(pitch, math.atan2(-flat.X, -flat.Z), 0)
	cam.FieldOfView = fov + self.kick
	cam.Focus = CFrame.new(Units.at(d.x, d.y + 1, d.z))
	self.last, self.mode, self.was, self.vel, self.first = here, mode, d.speed, Vector3.new(d.vx, d.vy, d.vz), false
end

return Cam
