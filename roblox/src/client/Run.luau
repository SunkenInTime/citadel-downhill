-- The renderer never advances the bike. All input, contacts, timers and
-- scoring go through the generated 120 Hz simulation, including half speed.
local Units = require(script.Parent.Units)
local E = game:GetService("ReplicatedStorage").Engine
local new = require(E.lualib_bundle).__TS__New
local EventBus = require(E.core.events).EventBus
local step = require(E.sim.step)
local state = require(E.sim.RiderState)
local items = require(E.sim.parkItems)
local flow = require(E.sim.flow)
local awards = require(E.app.save)
local lens = require(E.render.camera.CameraDirector)
local tuning = require(E.config.tuning)
local city = require(E.config.look).CITADEL_PLACEMENT.pos
local yard = require(E.world.course.yard)
local runs = require(E.world.course.park)
local endless = require(E.world.course.endless)
local runtime = require(E.Compat)
local dt = 1 / 120
local gatehouseTicks = math.round(2.6 / dt)
local Run = {}
Run.__index = Run

function Run.new()
	local self = setmetatable({
		layout = {},
		spot = yard.home,
		line = 0,
		solo = false,
		speed = 0,
		side = false,
		slow = false,
		classic = false,
		first = true,
		pure = false,
		previous = state:emptySnapshot(),
		current = state:emptySnapshot(),
		draw = state:emptySnapshot(),
		pacer = state:emptySnapshot(),
		input = state:emptyInput(),
		ev = new(EventBus),
		citadel = { x = city[1], y = city[2], z = city[3] },
		t = 0,
		best = {},
		attempts = {},
		jumps = {},
		route = "descent",
	}, Run)
	for i in yard.defaults do
		self.layout[i] = yard:defaultPlot(i - 1)
	end
	require(E.Compat).bake = require(script.Parent.Data).bake
	self.ev:on(function(_, event)
		if event.type == "respawn" then
			self.snap = true
			if self.mode == "park" then items:resetItems(self.course, self.s.z) end
		end
		if self.onEvent then self.onEvent(event, self.s) end
	end)
	self.feedback = function(_, message, bad)
		if self.onNotice then self.onNotice(message, bad) end
	end
	return self
end

function Run:edit(index, plot, solo)
	assert(yard:canPlace(plot.piece, index))
	self.spot, self.layout[index + 1], self.solo = index, table.clone(plot), solo
	self.grid = nil
	self.attempts[index], self.jumps[index] = nil, nil
end

function Run:load(mode, route, index)
	self.mode = mode
	self.streaming = nil
	self.streamFailure = nil
	self.generator = nil
	if mode == "park" and route == "yard" then
		self.spot = index or self.spot
		local solo = if self.solo then self.spot else nil
		if not self.grid or self.isolated ~= solo then
			self.grid = yard:buildYard(self.layout, solo)
			self.isolated = solo
		end
		self.route = "yard"
		self.course = self.grid.course
		self.course.start = yard:yardStart(self.spot)
	elseif mode == "park" then
		self.line = index or self.line
		self.lines = self.lines or runs:buildPark()
		self.route, self.course = "park", self.lines
		self.course.start = runs:startAt(self.line)
	elseif mode == "endless" then
		self.seed = self.seed or require(E.Compat).dailySeed()
		runtime.budget(0.036)
		self.generator = new(endless.EndlessGenerator, self.seed)
		runtime.budget(nil)
		self.route, self.course = "endless", self.generator.course
	else
		self.descent = self.descent or require(E.world.course.descent):buildDescent()
		self.route, self.course = "descent", self.descent
	end
	self:reset()
end

-- lerpSnapshot walks its destination. Give every input and output the
-- same two extra visual fields, including the session ghost.
local function clearLoad(self)
	self.vAccel = 0
	for _, sample in { self.previous, self.current, self.draw, self.pacer } do
		sample.bobTarget, sample.bailTime = 0, 0
	end
end

function Run:reset()
	local c, mode = self.course, self.mode
	if mode == "endless" and c.hf.rowLo > 0 then
		self:load("endless")
		return
	end
	local at = if mode == "title" then tuning.TITLE_VISTA else c.start
	local s = state:createRiderState(at.x, c:heightAt(at.x, at.z, 1e9), at.z, at.heading)
	self.s = s
	local n = c.hf:sample(s.x, s.z, {})
	s.nx, s.ny, s.nz = n.nx, n.ny, n.nz
	self.waiting = mode == "park"
	if self.waiting then
		items:resetItems(c)
		s.zone = c:zoneAt(s.z)
	end
	self.ctx = step:createSimContext(c, self.ev, mode)
	self.ctx.pure = self.pure
	state:snapshot(s, self.previous)
	state:snapshot(s, self.current)
	state:snapshot(s, self.draw)
	self.clock, self.acc, self.air, self.peak = 0, 0, 0, 0
	clearLoad(self)
	self.usedPedal, self.usedPump, self.mixed = false, false, false
	self.snap, self.done, self.banked = true, false, false
	self.result, self.coast = nil, 0
	self.director = new(lens.CameraDirector, 1.77)
	if mode == "title" or (self.first and (mode == "timeAttack" or mode == "flowScore")) then
		self.director:startOpening(c, s, if mode == "title" then "title" else "opening")
	else
		self.director.opening = 1
	end
	if mode ~= "title" then self.first = false end
	self.trace = {}
	self.ghost = if self.route == "yard"
		then self.attempts[self.spot]
		elseif self.route == "descent" and mode ~= "title" then self.pb
		else nil
	self.sampleTick = 0
	if self.onReset then self.onReset() end
end

function Run:rewind()
	if self.result then return end
	local s, c, gate = self.s, self.course
	for _, g in c.gates do
		if g.z > s.z and (not gate or g.z < gate.z) then gate = g end
	end
	if not gate then return end
	s.x, s.z = gate.x, gate.z - 2
	s.y, s.mode, s.heading, s.speed, s.immune = c:heightAt(s.x, s.z, 1e9), "ground", 0, 10, 1
	self.snap = true
	state:snapshot(s, self.previous)
	state:snapshot(s, self.current)
	clearLoad(self)
end

-- Keep the one-line coaching and the highlighted key in sync with
-- the short start-of-run prompts in Game.frame.
function Run:prompt()
	if self.mode == "park" then return nil end
	if not self.usedPedal and self.s.speed < 3 and self.clock > 1.2 then return "up" end
	if self.usedPedal and not self.usedPump and self.clock > 6 and self.clock < 16 and self.mode ~= "endless" then
		return "heavy"
	end
	return nil
end

function Run:record()
	local s = self.s
	if self.route == "yard" and s.runTime > 12 then return end
	if self.route ~= "descent" and self.route ~= "yard" or not s.started then return end
	self.sampleTick += 1
	if self.sampleTick % 4 ~= 1 or #self.trace > 18000 then return end
	table.insert(self.trace, table.clone(self.current))
	if self.route == "yard" and #self.trace == 13 then self.attempts[self.spot] = self.trace end
end

function Run:ghostPose()
	local g = self.ghost
	if not g or self.result then return end
	local time = self.s.runTime * 30
	local i = 1 + math.floor(time)
	if not g[i + 1] then return end
	state:lerpSnapshot(g[i], g[i + 1], time % 1, self.pacer)
	local a, b = self.pacer, self.draw
	local delta = (a.x - b.x) ^ 2 + (a.z - b.z) ^ 2 + (a.y - b.y) ^ 2
	if delta > 1.1 and delta < 125 ^ 2 then return a end
end

function Run:finish()
	if self.result then return end
	local s = self.s
	if self.route == "park" then flow:bankLine(s, self.ev) end
	local key = if self.route == "park" then self.line else self.mode
	local fast = self.mode == "timeAttack" or self.route == "park"
	local value = if fast then s.runTime elseif self.mode == "endless" then s.distance else s.score
	local old = self.best[key]
	if not self.mixed and (not old or fast and value < old or not fast and value > old) then
		self.best[key], self.banked = value, true
		if self.route == "descent" and fast then self.pb = self.trace end
	end
	-- Freeze the score, clock and replay at the crossing. The original
	-- director has another 2.6 seconds to swing low under the arch.
	self.result = {
		time = s.runTime,
		score = s.score,
		distance = s.distance,
		best = self.best[key],
		medal = if self.mode == "timeAttack" then awards:medalFor(s.runTime) else nil,
	}
	self.coast = if self.route == "descent" then gatehouseTicks else 0
	self.done = self.coast == 0
end

local function stream(run, c)
	if run.streamFailure then error(run.streamFailure) end
	if run.streaming then return end
	local g = run.generator
	local ahead = g.rowGen - math.floor(c.hf:zToRow(run.s.z))
	if ahead >= tuning.ENDLESS.aheadRows then return end
	run.streaming = g
	task.defer(function()
		-- Only the forward margin is in flight. If a slow client falls back,
		-- spend more time replenishing it before it enters the riding area.
		while run.generator == g do
			local lead = g.rowGen - c.hf:zToRow(run.s.z)
			if lead >= tuning.ENDLESS.aheadRows then break end
			runtime.budget(math.clamp(0.0018 + (tuning.ENDLESS.aheadRows - 4 - lead) * 0.00005, 0.0018, 0.011))
			local ok, err = xpcall(c.stream, debug.traceback, c, run.s.z)
			runtime.budget(nil)
			if not ok then
				if run.generator == g then run.streamFailure = err end
				break
			end
			-- The original stream rounds down to a whole row.
			if math.floor(c.hf:zToRow(run.s.z)) + tuning.ENDLESS.aheadRows <= g.rowGen then break end
			task.wait()
		end
		if run.streaming == g then run.streaming = nil end
	end)
end

function Run:advance(elapsed, controls)
	local mode, s, c = self.mode, self.s, self.course
	local delta = math.min(elapsed, 0.1)
	if mode == "park" and self.slow then
		delta *= 0.5
	end
	self.t += delta
	if mode == "title" or self.done then return delta end
	self.acc += delta
	self.clock += delta
	while self.acc >= dt do
		local i = self.input
		controls:sample(i)
		if self.coast > 0 then
			i.steer, i.heavy, i.lightPressed = 0, 0, false
		end
		if self.waiting then
			local backing = i.down > 0.3 and i.up <= 0.08
			if i.up <= 0.08 and not backing then
				self.acc = 0
				break
			end
			self.waiting = false
			s.speed = if backing then 0 elseif self.route == "yard" then self.speed else 17
			s.vz = -s.speed
		end
		if i.heavy > 0.5 then self.usedPump = true end
		if i.up > 0.1 then self.usedPedal = true end
		if
			self.director.opening < 0
			and (i.up > 0.05 or i.down > 0.05 or math.abs(i.steer) > 0.05 or s.speed > 0.5)
		then
			self.director:releaseOpening()
		end
		state:snapshot(s, self.previous)
		self.previous.bobTarget, self.previous.bailTime = self.current.bobTarget, self.current.bailTime
		local prevVy = s.vy
		step:step(s, i, self.ctx, dt)
		self.vAccel = self.vAccel * 0.8 + (s.vy - prevVy) / dt * 0.2
		if mode == "park" then
			items:stepItems(c, s, dt, self.feedback, self.ev)
			if self.route == "park" and runs:laneAt(self.line, s.x) ~= self.line then self.mixed = true end
			if self.onTick then self.onTick(s) end
		end
		state:snapshot(s, self.current)
		-- The bike is stepped at 120 Hz. Pass the resulting load and
		-- tumble time to all three render paths, including best runs.
		self.current.bobTarget = if s.mode == "ground" then math.clamp(-0.003 * self.vAccel, -0.07, 0.05) else 0
		self.current.bailTime = if s.mode == "bail" then s.bailT else 0
		self.acc -= dt
		if self.coast > 0 then
			self.coast -= 1
			if self.coast == 0 then
				self.done = true
				break
			end
			continue
		end
		self:record()
		self.peak = math.max(self.peak, s.speed)
		if s.mode == "air" then
			self.air += dt
		end
		if self.route == "yard" and (s.z < yard.yardEnd or s.z > 60) then
			self:reset()
			self.feedback(nil, "End of the grid · back at your start")
			return delta
		end
		if
			s.finished
			or (self.route == "park" and c.start.z - s.z >= runs.runLength)
			or (mode == "endless" and s.stillness > 3 and s.speed < 0.5)
		then
			self:finish()
			if self.done then break end
		end
	end
	if mode == "endless" then
		stream(self, c)
		local off = s.z * 0.985
		self.citadel.x = city[1] + (c:wallX(s.z) - 30) * 0.45
		self.citadel.y = city[2] + endless:endlessBaseY(off) - 300
		self.citadel.z = city[3] + off
	elseif self.citadel.z ~= city[3] then
		self.citadel.x, self.citadel.y, self.citadel.z = city[1], city[2], city[3]
	end
	state:lerpSnapshot(self.previous, self.current, math.min(1, self.acc / dt), self.draw)
	self.draw.bobTarget, self.draw.bailTime = self.current.bobTarget, self.current.bailTime
	return delta
end

function Run:camera(view, delta)
	local s, d = self.s, self.director
	d.cam.aspect = view.ViewportSize.X / math.max(1, view.ViewportSize.Y)
	d:update({
		s = self.draw,
		mode = s.mode,
		airT = s.airT,
		pred = s.predLand,
		apexIn = s.apexIn,
		gliding = s.gliding,
		finished = s.finished,
		shake = s.shake,
		tier = s.tier,
		course = self.course,
		citadel = self.citadel,
		classic = self.classic,
		sandbox = self.mode == "park",
		side = self.mode == "park" and self.side,
		dt = delta,
		time = self.t,
	})
	local cam = d.cam
	local pos, rot = cam.position, cam.rotation
	view.CameraType = Enum.CameraType.Scriptable
	view.CFrame = CFrame.new(Vector3.new(pos.x, pos.y, pos.z) * Units.studs)
		* CFrame.fromOrientation(rot.x, rot.y, rot.z)
	view.FieldOfView = cam.fov
	view.Focus = CFrame.new(Vector3.new(self.draw.x, self.draw.y + 1, self.draw.z) * Units.studs)
end

return Run
