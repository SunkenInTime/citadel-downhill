-- Studio only: rides a line by itself, for filming it and for timing frames over a whole run.
-- Set Auto to "easy", "jumps" or "sky" on yourself.
-- With a `want` it does tricks too, whatever the egg asks for when there is air enough: a rider for testing the egg run.
return function(id, data, asks)
	local goals = {}
	if id == "sky" then
		for _, o in data.course.items do if o[2] ~= 24 and (o[1] == "boost" or o[7]) then table.insert(goals, { o[2], o[4] }) end end
		table.insert(goals, { 44, -990 })
		-- Up the trail to the ramp first (art/world/plan.mjs), like anybody would.
		for _, p in { { 32, -40 }, { 34, -60 }, { 37.8, -73 } } do table.insert(goals, p) end
	else for _, p in data.paths[id] do table.insert(goals, { p[1], p[3] }) end end
	if id == "sky" then table.sort(goals, function(a, b) return a[2] > b[2] end) end
	local k, trick, held = 1, nil, 0
	local easy = { "Barspin", "Tailwhip", "180", "Backflip" }
	local turn = 0
	return function(s, out)
		while k < #goals and (if id == "sky" then goals[k][2] > s.z - 1 else math.sqrt((goals[k][1] - s.x) ^ 2 + (goals[k][2] - s.z) ^ 2) < 8 + s.speed * 0.5) do k += 1 end
		local want = math.atan2(-(goals[k][1] - s.x), -(goals[k][2] - s.z))
		local err = math.atan2(math.sin(want - s.heading), math.cos(want - s.heading))
		local limit = if id == "easy" then 22 elseif s.z < -540 and s.z > -640 then 25 else 27
		out.steer = math.clamp(-err * 3.6, -1, 1)
		-- Braking with the bars turned is a slide: only brake straight.
		out.up = if s.speed < limit or s.mode == "air" then 1 else 0
		out.down = if s.speed > limit + 1 and s.mode == "ground" and math.abs(out.steer) < 0.34 then 0.8 else 0
		out.pitch = -out.up
		if not asks then return end
		local wish, alarm = asks()
		if (wish == "Manual" or alarm == "shake") and alarm ~= "duck" and s.mode == "ground" then out.trick = true end
		if alarm == "duck" then out.heavy = 1 end
		if s.mode ~= "air" then trick = nil return end
		local left = if s.predLand.valid then s.predLand.t else 0
		if not trick and s.airT > 0.08 and s.airT < 0.3 and left > 0.75 then
			local w = asks()
			turn += 1
			trick = if w and table.find(easy, w) then w else easy[turn % 4 + 1]
			if (trick == "Backflip" and left < 1.5) then trick = "Barspin" end
			held = 0
			out.trickPressed = trick == "Barspin" or trick == "Tailwhip"
			out.trick = out.trickPressed
		end
		if trick then
			held += 1
			if trick == "Barspin" then out.steer = if held < 6 then 1 else 0
			elseif trick == "Tailwhip" then out.pitch, out.steer = -1, 0
			elseif trick == "180" then out.style, out.steer = held < 5, if held < 5 then 1 else 0
			elseif trick == "Backflip" then
				local on = math.abs(s.trick.pitch) < 4.4 and s.trick.pitch < 4.4 and held < 170
				out.style, out.pitch, out.steer = on, if on then 1 else -1, 0
			end
		end
	end
end
