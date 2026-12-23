--!native
-- The local bike. The 120 Hz physics, its race rules and the chase camera are the web game's own code;
-- this adds checkpoints, the sea and the lifts.
local RS = game:GetService("ReplicatedStorage")
local E, Units = RS.Engine, require(RS.Park.Units)
local new = require(E.lualib_bundle).__TS__New
local EventBus = require(E.core.events).EventBus
local step, state, items = require(E.sim.step), require(E.sim.RiderState), require(E.sim.parkItems)
local RACE, lens = require(E.world.course.raceTrack).RACE, require(E.render.camera.CameraDirector)
local nowhere = { x = 0, y = 0, z = -1e5 }
local S, DT = Units.studs, 1 / 120
local Ride = {}
Ride.__index = Ride

--- `park` is { course, top, lifts }.
function Ride.new(park, input)
	local self = setmetatable({ park = park, input = input, ev = new(EventBus), frame = state:emptyInput(),
		previous = state:emptySnapshot(), current = state:emptySnapshot(), draw = state:emptySnapshot(),
		acc = 0, marks = {}, markT = 0, load = 0, time = 0, director = new(lens.CameraDirector, 1.77) }, Ride)
	self.director.opening = 1
	self.ev:on(function(_, e)
		if e.type == "respawn" then self:recover() end
		self:feel(e)
		if self.onEvent then self.onEvent(e, self.s) end
	end)
	self.quiet = function() end
	self:place(park.top)
	return self
end

--- Set the bike down at rest. Also how a lift delivers you.
function Ride:place(at)
	local c = self.park.course
	local s = state:createRiderState(at.x, at.y, at.z, at.heading)
	s.y = c:heightAt(at.x, at.z, at.y + 0.5)
	self.s, self.ctx = s, step:createSimContext(c, self.ev, "park")
	self.ctx.trickGain, self.ctx.slam = RACE.trickGain, RACE.slam
	items:resetItems(c)
	self.marks = { { x = at.x, y = s.y, z = at.z, heading = at.heading } }
	self:cut()
end

-- The lens punches and knocks the web game gives the same moments (Game.onEvent).
function Ride:feel(e)
	local d, k = self.director, e.type
	if k == "pop" then if e.crest == "perfect" then d.fovKick = 2 end
	elseif k == "driftBoost" then d.fovKick = if e.tier == "super" then 3.5 else 2.2
	elseif k == "latch" then d:jolt(math.min(0.9, 0.15 + e.impact * 0.12))
	elseif k == "railSnap" then d.fovKick = math.max(d.fovKick, 1.6 + 1.4 * e.charge)
	elseif k == "unlatch" then if e.endPop then d.fovKick = 2.4 end
	elseif k == "railJoint" then d:jolt(0.12 + 0.4 * e.slide)
	elseif k == "bonk" then d.fovKick = math.max(d.fovKick, 1.2)
	elseif k == "slam" then d.fovKick = 3; d:jolt(0.5)
	elseif k == "bounce" then d.fovKick = 1.5 + 0.5 * math.min(5, e.n) end
end

function Ride:cut()
	state:snapshot(self.s, self.previous)
	state:snapshot(self.s, self.current)
	state:snapshot(self.s, self.draw)
	-- The drawn pose carries two fields the physics does not. Blending needs them on every sample.
	for _, sample in { self.previous, self.current, self.draw } do sample.bobTarget, sample.bailTime = 0, 0 end
	self.load, self.seat = 0, true
end

-- The physics only remembers safe ground. Up here most of the riding is on decks, so keep our own marks.
function Ride:mark(dt)
	local s = self.s
	self.markT += dt
	if self.markT < 0.25 or s.mode ~= "ground" or s.landedT < 0.4 or s.speed < 2 or s.y < 1.2 then return end
	self.markT = 0
	table.insert(self.marks, { x = s.x, y = s.y, z = s.z, heading = s.heading })
	if #self.marks > 60 then table.remove(self.marks, 1) end
end

function Ride:recover()
	local s, c = self.s, self.park.course
	-- A second or so back, so nobody is put down on the lip they just fell off.
	local at = self.marks[math.max(1, #self.marks - 5)]
	while #self.marks > 1 and self.marks[#self.marks] ~= at do table.remove(self.marks) end
	s.x, s.z, s.heading, s.speed = at.x, at.z, at.heading, 4
	s.y = c:heightAt(at.x, at.z, at.y + 0.5)
	s.vx, s.vy, s.vz = 0, 0, 0
	self:cut()
end

function Ride:advance(dt)
	local s, c = self.s, self.park.course
	self.acc += math.min(dt, 0.1)
	if self.input:take("reset") and s.mode ~= "bail" then self:recover() end
	while self.acc >= DT do
		self.input:sample(self.frame)
		if self.auto then self.auto(s, self.frame) end
		state:snapshot(s, self.previous)
		self.previous.bobTarget, self.previous.bailTime = self.current.bobTarget, self.current.bailTime
		local rise = s.vy
		step:step(s, self.frame, self.ctx, DT)
		self.load = self.load * 0.8 + (s.vy - rise) / DT * 0.2
		items:stepItems(c, s, DT, self.quiet, self.ev)
		state:snapshot(s, self.current)
		-- The rider's weight settles as the ground pushes.
		self.current.bobTarget = if s.mode == "ground" then math.clamp(-0.003 * self.load, -0.07, 0.05) else 0
		self.current.bailTime = if s.mode == "bail" then s.bailT else 0
		self:mark(DT)
		self.acc -= DT
	end
	if s.mode == "ground" then
		for _, l in self.park.lifts do
			if (s.x - l.x) ^ 2 + (s.z - l.z) ^ 2 < l.r * l.r and self.onLift then self.onLift() break end
		end
	end
	-- Into the sea, or the lake: a splash, and back to dry land.
	local wet = if s.z > -300 and c.hf:heightAt(s.x, s.z) > 100 then 142.6 else -0.35
	if s.y < wet and c.hf:heightAt(s.x, s.z) < wet and s.mode ~= "bail" then
		if self.onSplash then self.onSplash(s.x, wet, s.z) end
		self:recover()
	end
	state:lerpSnapshot(self.previous, self.current, math.min(1, self.acc / DT), self.draw)
	return self.draw
end

function Ride:camera(cam, dt)
	local d, s, at = self.director, self.s, self.draw
	self.time += dt
	d.cam.aspect = cam.ViewportSize.X / math.max(1, cam.ViewportSize.Y)
	local view = {
		s = at, mode = s.mode, airT = s.airT, pred = s.predLand, apexIn = s.apexIn, gliding = s.gliding, finished = false,
		shake = s.shake, tier = s.tier, course = self.park.course, citadel = nowhere, classic = false, sandbox = false, side = false,
		dt = dt, time = self.time,
	}
	if self.seat then self.seat = false; d:reset(view) else d:update(view) end
	local p, r = d.cam.position, d.cam.rotation
	cam.CameraType = Enum.CameraType.Scriptable
	cam.CFrame = CFrame.new(Units.at(p.x, p.y, p.z)) * CFrame.fromOrientation(r.x, r.y, r.z)
	cam.FieldOfView = d.cam.fov
	cam.Focus = CFrame.new(Units.at(at.x, at.y + 1, at.z))
end

return Ride
