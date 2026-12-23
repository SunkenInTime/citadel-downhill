-- Studio only: rides a line by itself, for filming it and for timing frames over a whole run.
-- Set Auto to "easy", "jumps" or "sky" on yourself.
return function(id, data)
	local goals = {}
	if id == "sky" then
		for _, o in data.course.items do if o[2] ~= 24 and (o[1] == "boost" or o[7]) then table.insert(goals, { o[2], o[4] }) end end
		table.insert(goals, { 44, -990 })
	else for _, p in data.paths[id] do table.insert(goals, { p[1], p[3] }) end end
	if id == "sky" then table.sort(goals, function(a, b) return a[2] > b[2] end) end
	local k = 1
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
	end
end
