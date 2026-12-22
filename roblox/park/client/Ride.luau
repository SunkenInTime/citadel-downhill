-- The local bike: the shared 120 Hz physics, a chase camera, checkpoints and the lifts.
local RS = game:GetService("ReplicatedStorage")
local E, Units = RS.Engine, require(RS.Park.Units)
local new = require(E.lualib_bundle).__TS__New
local EventBus = require(E.core.events).EventBus
local step, state, items = require(E.sim.step), require(E.sim.RiderState), require(E.sim.parkItems)
local S, DT = Units.studs, 1 / 120
local Ride = {}
Ride.__index = Ride

function Ride.new(park, input)
	local self = setmetatable({ park = park, input = input, ev = new(EventBus), frame = state:emptyInput(),
		previous = state:emptySnapshot(), current = state:emptySnapshot(), draw = state:emptySnapshot(),
		acc = 0, marks = {}, markT = 0, look = nil, fov = 70 }, Ride)
	self.ev:on(function(_, e)
		if e.type == "respawn" then self:recover() end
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
	self.ctx.trickGain, self.ctx.slam = 1.5, 0.3
	items:resetItems(c)
	self.marks = { { x = at.x, y = s.y, z = at.z, heading = at.heading } }
	self.look = at.heading
	self:cut()
end

function Ride:cut()
	state:snapshot(self.s, self.previous)
	state:snapshot(self.s, self.current)
	state:snapshot(self.s, self.draw)
	-- The drawn pose carries two fields the physics does not. Blending needs them on every sample.
	for _, sample in { self.previous, self.current, self.draw } do sample.bobTarget, sample.bailTime = 0, 0 end
	self.eye = nil
end

-- The physics only remembers safe ground. Up here most of the riding is on decks, so keep our own marks.
function Ride:mark(dt)
	local s = self.s
	self.markT += dt
	if self.markT < 0.25 or s.mode ~= "ground" or s.landedT < 0.5 or s.speed < 2 then return end
	self.markT = 0
	table.insert(self.marks, { x = s.x, y = s.y, z = s.z, heading = s.heading })
	if #self.marks > 40 then table.remove(self.marks, 1) end
end

function Ride:recover()
	local s, c = self.s, self.park.course
	-- A second or so back, so nobody is put down on the lip they just fell off.
	local at = self.marks[math.max(1, #self.marks - 5)]
	while #self.marks > 1 and self.marks[#self.marks] ~= at do table.remove(self.marks) end
	s.x, s.z, s.heading, s.speed = at.x, at.z, at.heading, 4
	s.y = c:heightAt(at.x, at.z, at.y + 0.5)
	s.vx, s.vy, s.vz = 0, 0, 0
	self.look = at.heading
	self:cut()
end

function Ride:advance(dt)
	local s, c = self.s, self.park.course
	self.acc += math.min(dt, 0.1)
	if self.input:take("reset") and s.mode ~= "bail" then self:recover() end
	while self.acc >= DT do
		self.input:sample(self.frame)
		state:snapshot(s, self.previous)
		step:step(s, self.frame, self.ctx, DT)
		items:stepItems(c, s, DT, self.quiet, self.ev)
		state:snapshot(s, self.current)
		self.current.bailTime = if s.mode == "bail" then s.bailT else 0
		self:mark(DT)
		self.acc -= DT
	end
	if s.y < 1.2 and s.mode == "ground" then
		for _, l in self.park.lifts do
			if (s.x - l.x) ^ 2 + (s.z - l.z) ^ 2 < l.r * l.r then
				if self.onLift then self.onLift() end
				self:place(self.park.top)
				break
			end
		end
		-- Off the grass and into the water.
		if math.abs(s.x) > 226 or s.z > 96 or s.z < -416 - 60 then self:place(self.park.top) end
	end
	state:lerpSnapshot(self.previous, self.current, math.min(1, self.acc / DT), self.draw)
	return self.draw
end

function Ride:camera(cam, dt)
	local d, s = self.draw, self.s
	local fast = math.clamp((d.speed - 6) / 22, 0, 1)
	local turn = math.atan2(math.sin(d.heading - self.look), math.cos(d.heading - self.look))
	self.look += turn * (1 - math.exp(-dt * (if s.mode == "air" then 3 else 6.5)))
	local back = CFrame.Angles(0, self.look, 0)
	local focus = Units.at(d.x, d.y + 1.5, d.z)
	-- High up, ease back and look down the line, so the next landing is on screen.
	local up = math.clamp((s.airT - 0.4) / 1.2, 0, 1) * (if s.mode == "air" then 1 else 0)
	self.up = (self.up or 0) + (up - (self.up or 0)) * (1 - math.exp(-dt * 3))
	local want = focus + back:VectorToWorldSpace(Vector3.new(0, 1.7 + self.up * 1.6, 5.4 + fast * 1.2 + self.up * 2.2) * S)
	self.eye = if self.eye then self.eye:Lerp(want, 1 - math.exp(-dt * 16)) else want
	local ahead = focus + back:VectorToWorldSpace(Vector3.new(0, -0.3 - self.up * 0.8, -4) * S)
	self.fov += (70 + fast * 16 - self.fov) * (1 - math.exp(-dt * 4))
	cam.CameraType = Enum.CameraType.Scriptable
	cam.CFrame = CFrame.lookAt(self.eye, ahead)
	cam.FieldOfView = self.fov
	cam.Focus = CFrame.new(focus)
end

return Ride
