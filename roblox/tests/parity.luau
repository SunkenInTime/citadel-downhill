-- Copied next to the generated Engine and the fresh TypeScript replay fixtures.
local expected = require("./fixtures")
local new = require("./generated/Engine/lualib_bundle").__TS__New
local EventBus = require("./generated/Engine/core/events").EventBus
local sim = require("./generated/Engine/sim/step")
local items = require("./generated/Engine/sim/parkItems")
local state = require("./generated/Engine/sim/RiderState")
local CameraDirector = require("./generated/Engine/render/camera/CameraDirector").CameraDirector
local look = require("./generated/Engine/config/look")
local coach = require("./generated/Engine/ui/PracticeCoach")
local yard = require("./generated/Engine/world/course/yard")
local park = require("./generated/Engine/world/course/park")
local dt = 1 / 120
-- The browser HUD decides what to show. Exercise the generated view model
-- across real air-to-ground transitions, including zero-based live indices.
local function checkIndicator()
	local hud=new(require("./generated/Engine/ui/Hud").Indicator)
	local s=state:createRiderState(0,0,0,0)
	local function frame(mode,seconds)
		s.mode=mode
		hud:update(s,seconds or dt,false)
		return hud.view
	end
	s.airT=0.65
	assert(not frame("air") and hud.airHint)
	table.insert(s.trick.pending,{name="Barspin",score=125})
	s.trick.yaw,s.trick.yawV=2*math.pi,1
	local air=frame("air")
	assert(air.chips[1]=="BARSPIN" and air.chips[2]=="360" and air.live==1 and not hud.airHint)
	hud:onEvent({type="trick",name="Barspin",score=125})
	hud:onEvent({type="trick",name="360",score=300})
	hud:onEvent({type="land",grade="butter",stomp=true})
	local result=frame("ground")
	assert(result.score=="+425" and result.badge=="butter stomp" and result.tone=="butter")
	hud:resetRide()
	assert(frame("air"))
	hud:onEvent({type="land",grade="sketchy"})
	local lost=frame("ground")
	assert(lost.lost and lost.chips[2]=="360" and lost.tone=="sketchy")
	hud:resetRide()
	table.clear(s.trick.pending)
	s.trick.yaw,s.trick.yawV=0,0
	assert(not frame("air") and not hud.airHint,"First jump controls never retired")
	s.drifting,s.driftCharge,s.driftT=true,0.75,0.62
	local drift=frame("ground")
	assert(drift.stage==1 and math.abs(drift.bar-0.5)<0.001)
	s.driftT=1.1
	assert(frame("ground").stage==2)
	hud:onEvent({type="driftBoost",tier="super",gain=5.63})
	s.drifting=false
	local boost=frame("ground")
	assert(boost.badge=="super whip" and boost.score=="+5.6 m/s")
	s.railSlideT,s.railSlideCharge=0.3,0.61
	local rail=frame("grind",0.85)
	assert(rail.chips[1]=="RAIL SLIDE" and rail.stage==1 and hud.railHint)
	print("Trick chain, landings, hint retirement and charged slides matched")
end
checkIndicator()

local layout = {}
for i in ipairs(yard.defaults) do layout[i] = yard:defaultPlot(i - 1) end
local field = yard:buildYard(layout)
local positions = look.CITADEL_PLACEMENT.pos
local citadel = { x = positions[1], y = positions[2], z = positions[3] }
local runs, descent, endless
local function courseFor(case)
	local route = case.route
	if route == "yard" then return field.course, yard:yardStart(case.index), "park" end
	if route == "park" then
		runs = runs or park:buildPark()
		return runs, park:startAt(case.index), "park"
	end
	if route == "endless" then
		endless = endless or new(require("./generated/Engine/world/course/endless").EndlessGenerator, 276).course
		return endless, endless.start, route
	end
	descent = descent or require("./generated/Engine/world/course/descent"):buildDescent()
	local z = tonumber(string.match(case.name, "%-?%d+"))
	if case.index == 0 then return descent, descent.start, route end
	return descent, { x = descent:lineX(z), z = z, heading = descent.spine:heading(z) }, route
end

local checks = table.clone(expected.keys)
for _, key in { "flip", "spin", "trick", "camX", "camY", "camZ", "lens", "cue", "events" } do
	table.insert(checks, key)
end
local function replay(case)
	local course, start, mode = courseFor(case)
	course.start = start
	items:resetItems(course)
	local s = state:createRiderState(start.x, course:heightAt(start.x, start.z, 1e9), start.z, start.heading)
	local n = course.hf:sample(s.x, s.z, {})
	s.nx, s.ny, s.nz = n.nx, n.ny, n.nz
	s.speed, s.vz, s.zone = case.speed, -case.speed, course:zoneAt(s.z)
	local ctx = sim:createSimContext(course, new(EventBus), mode)
	local snap, director, actions = state:emptySnapshot(), new(CameraDirector, 1.7), {}
	local events = {}
	ctx.ev:on(function(_, event) table.insert(events, event.type) end)
	for tick, input in case.actions do actions[tonumber(tick)] = input end
	local input = state:emptyInput()
	for i = 1, #case.samples * 30 do
		local light, trick, style = input.light, input.trick, input.style
		if actions[i] then
			for k, v in actions[i] do input[k] = v end
		end
		input.pitch = input.down - input.up
		input.lightPressed, input.lightReleased = input.light and not light, not input.light and light
		input.trickPressed, input.stylePressed = input.trick and not trick, input.style and not style
		sim:step(s, input, ctx, dt)
		if mode == "park" then
			items:stepItems(course, s, dt, function(_, msg) table.insert(events, msg) end, ctx.ev)
		end
		state:snapshot(s, snap)
		director:update({
			s = snap, mode = s.mode, airT = s.airT, pred = s.predLand, apexIn = s.apexIn,
			gliding = s.gliding, finished = s.finished, shake = 0, tier = s.tier, course = course,
			citadel = citadel, classic = false, sandbox = case.route == "yard", side = false, dt = dt, time = i * dt,
		})
		if i % 30 ~= 0 then continue end
		local cam, cue = director.cam, ""
		if mode == "park" then
			local a = coach:approaching(course, s)
			local spot = if case.route == "yard" then coach:closest(field.spots, s) else nil
			local line = if case.route == "park" then case.index else nil
			cue = table.concat(coach:coaching(s, spot, line, a.target, false, a.surface, a.crossing), "|")
		end
		local extra = { flip = s.trick.pitch, spin = s.trick.yaw, trick = s.trick.name or "",
			camX = cam.position.x, camY = cam.position.y, camZ = cam.position.z, lens = cam.fov,
			cue = cue, events = table.concat(events, "|") }
		for j, key in ipairs(checks) do
			local value = if j > #expected.keys then extra[key] else s[key]
			local target = case.samples[i / 30][j]
			if value == target then continue end
			if type(value) == "number" and type(target) == "number" and math.abs(value - target) < 0.0001 then continue end
			return string.format("%s, tick %d, %s: web %s, Luau %s", case.name, i, key, tostring(target), tostring(value))
		end
		table.clear(events)
	end
	return nil
end

local failed = 0
for _, case in expected.cases do
	local failure = replay(case)
	if failure then
		failed += 1
		print(failure)
	end
end
print(string.format("%d of %d trajectories match", #expected.cases - failed, #expected.cases))
assert(failed == 0, "Luau diverged from web game")

if #expected.stream > 0 then
	local imul = require("./generated/Engine/Compat").imul
	local hf = endless.hf
	local names = {"height", "flowers", "sun"}
	for _, check in expected.stream do
		endless:stream(check.z)
		assert(hf.rowLo == check.startRow, "Endless retired live terrain")
		for i, field in {hf.h, hf.map, hf.ceil} do
			local hash = 2166136261
			for row = check.endRow - 4, check.endRow - 1 do
				local base = hf:idx(0, row)
				for col = 0, hf.nx - 1 do
					hash = imul(bit32.bxor(hash, buffer.readu32(field.data, (base + col) * 4)), 16777619)
				end
			end
			assert(check.hashes[i] == hash, "Endless " .. names[i] .. " diverged at " .. check.endRow)
		end
	end
	assert(hf.rowLo > 0, "Endless never recycled a row")
	print("Matched web height, flower and sun data through", #expected.stream, "Endless updates")
end
