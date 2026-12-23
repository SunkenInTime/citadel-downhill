-- The chase. She is a distance behind you, not a body in the world: that is fair, costs nothing, and can never get
-- stuck on a tree. She is only drawn when there is something to see: asleep, waking, passing over, breathing fire
-- across the trail ahead, or coming down on you. The rest of the time you know her by her shadow and her wings.
local Park, Engine = game:GetService("ReplicatedStorage").Park, game:GetService("ReplicatedStorage").Engine
local Units, Eggs = require(Park.Units), require(Park.Eggs)
local Creatures, Meshes, Joints = require(script.Parent.Creatures), require(script.Parent.Meshes), require(script.Parent.Joints)
local S, L = Units.studs, Eggs.lead
local Mother = {}
Mother.__index = Mother
local BED = { x = 19.5, z = -24, turn = 0.9 } -- where she sleeps, between two of the gates
local function smooth(a, b, x) local t = math.clamp((x - a) / (b - a), 0, 1) return t * t * (3 - 2 * t) end
-- Fire only where there is road to dodge on: never over a gap, a landing or the roofs.
local OPEN = { easy = { { -120, -560 }, { -640, -930 } }, jumps = { { -148, -286 }, { -452, -505 }, { -880, -955 } } }
local MEET = 2.6 -- seconds from first sight of her to when she goes over your head

function Mother.new(course, paths, audio)
	local self = setmetatable({ course = course, paths = paths, audio = audio, lead = 0, state = "sleep", t = 0, beat = 0, clock = 0, strips = {}, next = 8, calm = 0, dark = 0 }, Mother)
	return self
end

--- Breathing out is when the steam shows; breathing in is the moment to grab.
function Mother:breath() return math.sin(self.clock * 1.35) end
function Mother:asleep() return self.state == "sleep" end

--- The egg is gone. `quiet` for a grab between breaths, `late` extra seconds from soft tyres.
function Mother:wake(family, quiet, late, streak, gentle)
	self.family = Eggs.families[family]
	self.extra = math.min(6, streak or 0) * 0.5 -- egg after egg makes her faster
	self.speed = self.family.speed + self.extra
	self.lead = math.min(L.start, self.family.behind) + (if quiet then L.quiet else 0)
	self.held = late or 0 -- seconds before she sets off
	self.gentle = gentle
	self.state, self.t = "wake", 0
	self.next, self.calm, self.low, self.lowT = if gentle then 14 else 4, 0, 0, 0
	self.turn = 0
	self.snatch = nil
end
--- Whatever she was doing, she is not doing it any more, and neither is her breath.
function Mother:stop()
	local a = self.act
	if a and a.mouth then a.mouth:Destroy() end
	self.act = nil
end
--- She lost, or the egg is home, or it is lying on the trail: she goes back to bed.
function Mother:rest()
	if self.state == "sleep" then return end
	self:stop()
	self.snatch = nil
	self.state, self.t = "sleep", 0
	for _, s in self.strips do s.part:Destroy(); s.flame:Destroy() end
	table.clear(self.strips)
end
--- A trick, a boost or a dodge.
function Mother:shake(metres)
	if self.snatch then
		self.snatch = nil
		self.lead = L.shake
		self.calm = 3
		return true
	end
	self.lead = math.max(self.lead, math.min(self.family.behind, self.lead + metres))
	return false
end

--- The trail nearest to a place: which, how far along, and how far off it.
function Mother:trail(x, z)
	local best, name, at = 1e9, nil, 1
	for id, path in self.paths do
		for i, p in path do
			local d = (p[1] - x) ^ 2 + (p[3] - z) ^ 2
			if d < best then best, name, at = d, id, i end
		end
	end
	return name, at, math.sqrt(best)
end
--- A point `metres` further along a trail, and the way it runs there.
function Mother:along(name, i, metres)
	local path = self.paths[name]
	while path[i + 1] do
		local a, b = path[i], path[i + 1]
		local d = math.sqrt((b[1] - a[1]) ^ 2 + (b[3] - a[3]) ^ 2)
		if metres <= d then
			local k = metres / d
			return a[1] + (b[1] - a[1]) * k, a[3] + (b[3] - a[3]) * k, (b[1] - a[1]) / d, (b[3] - a[3]) / d
		end
		metres -= d
		i += 1
	end
	return nil
end

--- Is there `metres` of plain road ahead?
function Mother:clear(s, metres)
	local name, i, off = self:trail(s.x, s.z)
	if off > 9 or not OPEN[name] then return false end
	for _, r in OPEN[name] do if s.z < r[1] and s.z - metres > r[2] then return true, name, i end end
	return false
end
function Mother:ignite(s, further, side)
	local name, i, off = self:trail(s.x, s.z)
	if off > 9 or not OPEN[name] then return false end
	local x, z, dx, dz = self:along(name, i, math.clamp(s.speed * 2.5, 34, 78) + further)
	if not x then return false end
	local ok = false
	for _, r in OPEN[name] do if z < r[1] and z > r[2] then ok = true end end
	if not ok then return false end
	-- A little over half the trail, on one side. The other side is always open.
	local half = 6.2
	local wide = half * 1.15
	local cx, cz = x - dz * side * (half - wide / 2), z + dx * side * (half - wide / 2)
	local y = self.course:heightAt(cx, cz, 1e9)
	local n = self.course.hf:sample(cx, cz, {})
	local up = Vector3.new(n.nx, n.ny, n.nz)
	local ahead = Vector3.new(dx, 0, dz)
	local p = Instance.new("Part")
	p.Name, p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.CastShadow = "Fire", true, false, false, false, false
	p.Material, p.Color, p.Transparency = Enum.Material.SmoothPlastic, Color3.fromRGB(64, 34, 40), 0.2 -- scorched ground: dark on every road there is
	p.Size = Vector3.new(wide, 0.06, 2.4) * S
	p.CFrame = CFrame.lookAlong(Units.at(cx, y + 0.12, cz), (ahead - up * ahead:Dot(up)).Unit, up)
	p.Parent = workspace
	local glow = p:Clone()
	glow.Name, glow.Material, glow.Color, glow.Size, glow.CFrame = "Glow", Enum.Material.Neon, Color3.fromRGB(255, 96, 24), Vector3.new(wide - 0.5, 0.06, 1) * S, p.CFrame + up * 0.05
	glow.Parent = p
	local flame = Instance.new("ParticleEmitter")
	flame.Texture, flame.Rate, flame.Enabled = "rbxasset://textures/particles/fire_main.dds", 46, false
	flame.Lifetime, flame.Speed, flame.SpreadAngle = NumberRange.new(0.35, 0.7), NumberRange.new(9, 17), Vector2.new(10, 10)
	flame.Size = NumberSequence.new({ NumberSequenceKeypoint.new(0, 5), NumberSequenceKeypoint.new(1, 0.8) })
	flame.Color = ColorSequence.new(Color3.fromRGB(255, 190, 60), Color3.fromRGB(232, 48, 20))
	flame.LightEmission, flame.LightInfluence, flame.EmissionDirection, flame.Rotation, flame.Parent = 0.75, 0, Enum.NormalId.Top, NumberRange.new(0, 360), p
	table.insert(self.strips, { part = p, glow = glow, flame = flame, x = cx, z = cz, dx = dx, dz = dz, wide = wide, t = 0, warn = 1.5, last = 3.6 + further / 14, top = y })
	return true, Units.at(cx, y, cz), Vector3.new(dx, 0, dz)
end

--- Fires that are burning: did the rider go through one, or over it? Returns "burn", "hop" or nil.
function Mother:touch(s)
	local got = nil
	for _, f in self.strips do
		if f.done or f.t < f.warn or f.t > f.last then continue end
		local along = (s.x - f.x) * f.dx + (s.z - f.z) * f.dz
		local across = math.abs(-(s.x - f.x) * f.dz + (s.z - f.z) * f.dx)
		if math.abs(along) < 1.2 and across < f.wide / 2 + 0.2 then
			if s.y - f.top < 0.55 and s.mode == "ground" then f.done = true; got = "burn"
			elseif s.mode == "air" and s.y - f.top < 7 then f.done = true; got = "hop" end
		end
	end
	return got
end
--- What the rider should do about her right now: "duck", "fire", "shake" or nil. The egg says it.
function Mother:alarm()
	if self.snatch then return "shake" end
	local a = self.act
	if a and a.kind == "swoop" and a.t < MEET then return "duck" end
	if a and a.kind == "fire" and a.t < 2 then return "fire" end
	return nil
end

--- Every frame. `carrying` while the egg is on the bike. Returns "taken" when she gets it.
function Mother:update(s, d, dt, now, carrying, eye)
	self.clock += dt
	self.t += dt
	local out = nil
	local here = Units.at(d.x, d.y, d.z)
	local facing = Vector3.new(-math.sin(d.heading), 0, -math.cos(d.heading))
	for i = #self.strips, 1, -1 do
		local f = self.strips[i]
		f.t += dt
		local burning = f.t > f.warn and f.t < f.last
		f.flame.Enabled = burning
		f.part.Transparency = 0.2 + 0.8 * smooth(f.last, f.last + 0.8, f.t)
		f.glow.Transparency = if f.t < f.warn then 0.1 + 0.8 * (math.sin(f.t * 15) * 0.5 + 0.5) else 0.1 + 0.9 * smooth(f.last, f.last + 0.4, f.t)
		if f.t > f.last + 1.2 then f.part:Destroy(); table.remove(self.strips, i) end
	end

	if self.state ~= "sleep" and carrying then
		if self.state == "wake" and self.t > 1.6 + self.held then self.state = "chase" end
		if self.state == "chase" and s.mode ~= "bail" then
			-- Riding round in circles is standing still.
			if s.z < self.low - 0.5 or self.low == 0 then self.low, self.lowT = s.z, 0 else self.lowT += dt end
			local pace = if self.lowT > 5 then 0 else s.speed
			-- She gets into her stride: the further down the hill, the faster she flies.
			self.speed = self.family.speed + self.extra + (self.family.top - self.family.speed) * math.clamp((-31 - s.z) / 900, 0, 1)
			self.calm = math.max(0, self.calm - dt)
			if self.calm == 0 and not self.snatch then self.lead = math.clamp(self.lead + (pace - self.speed) * dt, if self.gentle then 12 else 0, math.max(self.lead, self.family.behind)) end
			if self.lead <= 0 and not self.snatch then
				self.snatch = 0
				self:stop()
				self.act = { kind = "dive", t = 0 }
				self.audio:roar(1)
			end
			if self.snatch then
				self.snatch += dt
				-- Speed shakes her too, not only tricks.
				if s.speed > self.speed + 7 and self.snatch > 0.6 then self:shake(0); out = "slipped"
				elseif self.snatch > L.snatch and s.mode == "ground" then
					self.snatch = nil
					self.act = { kind = "away", t = 0, from = here, dir = facing }
					self.state, self.t = "home", 0
					out = "taken"
				end
			end
			-- Something to look at, now and then, when there is time to look.
			if not self.act then
				self.next -= dt
				if self.next <= 0 and s.speed > 9 and (s.mode == "ground" or self.next < -5) then
					-- What she does next. Never the same thing twice running, and never where there is no room for it.
					local fires = self.family.fires
					local plan = if self.gentle or s.mode ~= "ground" or self.last == "swoop" and fires == 0 then "pass" elseif fires > 0 and self.last ~= "fire" then "fire" else "swoop"
					local done = false
					if plan == "fire" and self:clear(s, math.clamp(s.speed * 2.5, 34, 78) + 6) then
						local side, first = if math.random() < 0.5 then -1 else 1, nil
						for n = 1, fires do
							local lit, where, way = self:ignite(s, (n - 1) * 26, side)
							first = first or lit and { where, way }
							side = -side
						end
						if first then done = true; self.act = { kind = "fire", t = 0, at = first[1], way = first[2], from = here }; self.audio:roar(0.6) end
					elseif plan == "swoop" then
						local ok, name, i = self:clear(s, s.speed * MEET + 4)
						if ok then done = true; self.act = { kind = "swoop", t = 0, name = name, i = i }; self.audio:roar(0.8) end
					end
					if done then self.last = plan; self.next = 13 - fires * 2 + math.random() * 4
					elseif plan == "pass" or (self.next < -7 and s.speed > 8) then
						self.last, self.next = "pass", 10 + math.random() * 5
						self.act = { kind = "pass", t = 0, side = if math.random() < 0.5 then -1 else 1 }
					end
				end
			end
		end
	end
	local a = self.act
	if a and a.kind == "swoop" and carrying and a.lx and not a.met and a.t >= MEET then
		a.met = true
		-- Under her claws is fine, out of her way is fine, over her is fine. Sat up in the middle of the road is not.
		local clearOf = math.abs((s.x - a.lx) * a.dz - (s.z - a.lz) * a.dx) > 2.6
		if s.mode ~= "bail" then out = out or (if s.tuck > 0.45 or clearOf or s.mode ~= "ground" then "ducked" else "clipped") end
	end
	if self.state == "home" and self.t > 4.5 then self.state = "sleep"; self.act = nil end
	self:draw(here, facing, d, dt, eye)
	self:shadow(d, dt, carrying)
	return out
end

function Mother:draw(here, facing, d, dt, eye)
	if not self.body then
		self.body = Creatures.mother()
		if not self.body then return end
	end
	local a = self.act
	local right = facing:Cross(Vector3.yAxis)
	if a then
		a.t += dt
		local t = a.t
		self.body.puppet:show(true)
		if a.kind == "pass" then
			-- Over your shoulder, past you, and away in a bank across the sky.
			if not a.lane then a.lane = facing end
			a.lane = a.lane:Lerp(facing, 1 - math.exp(-dt * 1.2)).Unit
			local r = a.lane:Cross(Vector3.yAxis)
			local ahead = -26 + 31 * t + 4 * t * t
			local out = smooth(1.1, 3.4, t)
			local p = here + (a.lane * ahead + r * a.side * (3 + out * 52) + Vector3.yAxis * (12 - 3 * smooth(0, 1, t) + out * 15)) * S
			local v = if a.last then p - a.last else a.lane
			a.last = p
			self.body:pose(CFrame.lookAlong(p, v.Unit) * CFrame.Angles(0, 0, -a.side * out * 0.8), dt, { flap = 1, beat = 1.25, jaw = smooth(0.7, 0.9, t) * (1 - smooth(1.6, 1.9, t)), look = p + v.Unit * 60 * S, glide = out * 0.7 })
			if t > 3.8 then self.act = nil end
		elseif a.kind == "swoop" then
			-- Straight up the trail at you, claws down, and over your head if you get it down in time.
			local left = MEET - t
			local path = self.paths[a.name]
			local function off(i) return (path[i][1] - d.x) ^ 2 + (path[i][3] - d.z) ^ 2 end
			while path[a.i + 1] and off(a.i + 1) < off(a.i) do a.i += 1 end
			local gap = left * 38
			local p
			if gap > 0 then
				local x, z, dx, dz = self:along(a.name, a.i, gap)
				if not x then self.act = nil return end
				-- She lines up on you until the last second, then she is committed.
				if left > 0.75 or not a.side then
					local near, nz = self:along(a.name, a.i, 0.1)
					local want = math.clamp((d.x - near) * -dz + (d.z - nz) * dx, -5, 5)
					a.side = if a.side then a.side + (want - a.side) * (1 - math.exp(-dt * 5)) else want
				end
				x, z = x - dz * a.side, z + dx * a.side
				a.dx, a.dz, a.lx, a.lz = dx, dz, x, z
				p = Units.at(x, self.course:heightAt(x, z, d.y + 14) + 4.1 + 0.0034 * gap * gap, z)
				a.last = p
			else
				p = a.last + (Vector3.new(-a.dx, 0, -a.dz) * -gap + Vector3.yAxis * (4.4 * smooth(0, 6, -gap) + 0.01 * gap * gap)) * S
			end
			local way = Vector3.new(-a.dx, -0.2 * smooth(0, 60, gap), -a.dz).Unit
			self.body:pose(CFrame.lookAlong(p, way), dt, { flap = 1, beat = 1.6, jaw = smooth(1.5, 0.8, left), look = if left > 0.3 then here + Vector3.new(0, 3, 0) else p + way * 60 * S, claws = smooth(1.4, 0.7, left), glide = smooth(1.2, 0.5, left) * 0.85 })
			if t > MEET + 1.6 then self.act = nil end
		elseif a.kind == "fire" then
			-- Ahead of you, breathing down across the trail, then up and gone.
			local over = a.at - a.way * 10 * S + Vector3.new(0, 11 * S, 0)
			local start = a.from - facing * 24 * S + Vector3.new(0, 13 * S, 0)
			local p = if t < 0.9 then start:Lerp(over, smooth(0, 0.9, t)) else over + (a.way * 20 * smooth(1.5, 4, t) + Vector3.yAxis * 34 * smooth(1.6, 4, t)) * S * 1.6
			self.body:pose(CFrame.lookAlong(p, a.way) * CFrame.Angles(-0.25 * smooth(0.5, 1, t) + 0.5 * smooth(1.8, 2.8, t), 0, 0), dt, { flap = 1, beat = 1.5, jaw = smooth(0.8, 1.1, t) * (1 - smooth(1.8, 2.1, t)), look = a.at })
			if not a.breath and self.body.frames then
				local e = Instance.new("ParticleEmitter")
				e.Texture, e.Rate, e.Lifetime, e.Speed = "rbxasset://textures/particles/fire_main.dds", 70, NumberRange.new(0.35, 0.5), NumberRange.new(70, 90)
				e.Size, e.Color = NumberSequence.new({ NumberSequenceKeypoint.new(0, 1.2), NumberSequenceKeypoint.new(1, 6) }), ColorSequence.new(Color3.fromRGB(255, 230, 130), Color3.fromRGB(255, 80, 20))
				e.LightEmission, e.LightInfluence, e.SpreadAngle, e.EmissionDirection, e.Enabled = 0.9, 0, Vector2.new(9, 9), Enum.NormalId.Front, false
				local at = Instance.new("Attachment")
				at.Parent = workspace.Terrain
				e.Parent = at
				a.breath, a.mouth = e, at
			end
			if a.breath then
				local m = self.body.frames.jaw.Position
				a.mouth.WorldCFrame = CFrame.lookAt(m, a.at)
				a.breath.Enabled = t > 1.05 and t < 1.8
			end
			if t > 4 then self:stop() end
		elseif a.kind == "dive" then
			-- Coming down on you from behind, claws first. A trick sends her up again.
			local k = if self.snatch then self.snatch / L.snatch else 1
			if not self.snatch and not a.off then a.off = 0 end
			if a.off then a.off += dt end
			local up = 11 - 6.2 * smooth(0, 1, k) + (if a.off then 34 * smooth(0, 1.1, a.off) else 0)
			local p = here + (facing * (-3 + 5 * smooth(0, 0.6, k) + (if a.off then 14 * smooth(0, 1.2, a.off) else 0)) + Vector3.yAxis * up + right * (if a.off then 16 * smooth(0, 1.2, a.off) else 0)) * S
			-- Nose down, so her tail stays up out of the view.
			self.body:pose(CFrame.lookAlong(p, facing) * CFrame.Angles(if a.off then -0.05 else -0.16, 0, math.sin(t * 5) * 0.08), dt, { flap = 1, beat = 2.4, jaw = if a.off then 0.9 else 0.35, look = if a.off then p + facing * 60 * S else here, claws = if a.off then 0 else 1 })
			if a.off and a.off > 1.4 then self.act = nil end
		elseif a.kind == "away" then
			-- Home with it, up over the trail where you can watch it go.
			local p = a.from + (a.dir * (4 + 24 * t) + Vector3.yAxis * (6 + 7 * t + 5.5 * t * t)) * S
			self.claw = CFrame.lookAlong(p, a.dir) * CFrame.new(0, -2.6 * S, 1.6 * S)
			self.body:pose(CFrame.lookAlong(p, (a.dir + Vector3.yAxis * 0.06).Unit), dt, { flap = 1, beat = 1.9, jaw = 0.2, look = p + a.dir * 80 * S, claws = 1 })
			if t > 4 then self.act = nil; self.claw = nil end
		end
		return
	end
	-- At home on the summit.
	local ground = self.ground or self.course:heightAt(BED.x, BED.z, 1e9)
	self.ground = ground
	if self.state == "sleep" or self.state == "wake" then
		local far = (Units.at(BED.x, ground, BED.z) - eye).Magnitude / S
		self.body.puppet:show(far < 240)
		if far > 240 then return end
		local up = if self.state == "wake" then smooth(0.25, 1.1, self.t) else 0
		local off = if self.state == "wake" then smooth(1.5 + self.held, 3 + self.held, self.t) else 0
		local breath = self:breath()
		local cf = CFrame.new(Units.at(BED.x, ground + 1.35 + breath * 0.07 * (1 - up) + up * 1.1 + off * 26, BED.z - off * 30)) * CFrame.Angles(0, BED.turn * (1 - off), 0) * CFrame.Angles(up * 0.22, 0, 0)
		self.body:pose(cf, dt, { curl = 1 - up, flap = math.max(0, up * 1.1 - 0.1), beat = if off > 0 then 1.8 else 0.6, jaw = if self.state == "wake" then smooth(0.7, 0.95, self.t) * (1 - smooth(2, 2.4, self.t)) else math.max(0, breath) * 0.06, look = here + Vector3.new(0, 3, 0) })
	else self.body.puppet:show(false) end
end

--- Her own shape pressed flat, about half size so that it fits the trail.
local FLAT = 0.52
local function silhouette()
	local j, list = Joints.mother, {}
	local function add(id, x, z, scale, wing)
		local p = Meshes.clone(id, CFrame.identity, FLAT * (scale or 1))
		if not p then return end
		p.Name, p.Material, p.Color, p.Transparency, p.CastShadow = "Shadow", Enum.Material.Neon, Color3.fromRGB(20, 16, 44), 1, false
		p.Size = Vector3.new(p.Size.X, 0.05, p.Size.Z)
		p.Parent = workspace
		local c = Meshes.centers[id] * FLAT * (scale or 1)
		table.insert(list, { part = p, size = p.Size, x = x * FLAT * S + c.X, z = z * FLAT * S + c.Z, wing = wing })
	end
	add("MumBody", 0, 0)
	for _, side in { "R", "L" } do
		local w, t = j["wing" .. side], j["wrist" .. side]
		add("MumWingIn" .. side, w[1], w[3], 1, true)
		add("MumWingOut" .. side, w[1] + t[1], w[3] + t[3], 1, true)
	end
	local z = j.neck[3]
	for i, k in j.neckScale do add("MumNeck", 0, z, k); z -= j.neckStep[i] end
	add("MumHead", 0, z)
	z = j.tail[3]
	for i, k in j.tailScale do add("MumTail", 0, z, k); z += j.tailStep[i] end
	return list
end
--- It comes up from behind as she closes, and lies right over you when she is about to strike.
function Mother:shadow(d, dt, carrying)
	local near = if carrying and self.state == "chase" then 1 - smooth(L.close * 0.2, L.shadow, self.lead) else 0
	if self.snatch then near = 1 end
	self.dark += (near - self.dark) * (1 - math.exp(-dt * 4))
	if self.dark < 0.02 and not self.shaded then return end
	self.shade = self.shade or silhouette()
	self.shaded = self.dark >= 0.02
	local beat = 0.86 + 0.14 * math.sin(self.clock * (3.2 + self.dark * 4))
	local f = Vector3.new(-math.sin(d.heading), 0, -math.cos(d.heading))
	local at = Vector3.new(d.x, 0, d.z) - f * (self.lead * 0.55 * (1 - self.dark) - 1.5 * self.dark)
	local hit = self.course:groundAt(at.X, at.Z, d.y + 2, self.hit or {})
	self.hit = hit
	local up = Vector3.new(hit.nx, hit.ny, hit.nz)
	local root = CFrame.lookAlong(Units.at(at.X, hit.h + 0.09, at.Z), (f - up * f:Dot(up)).Unit, up)
	local parts, cfs = {}, {}
	for i, b in self.shade do
		local k = if b.wing then beat else 1
		if b.wing then b.part.Size = Vector3.new(b.size.X * k, b.size.Y, b.size.Z) end
		b.part.Transparency = if self.shaded then 1 - 0.42 * self.dark else 1
		parts[i], cfs[i] = b.part, root * CFrame.new(b.x * k, i * 0.004, b.z)
	end
	workspace:BulkMoveTo(parts, cfs, Enum.BulkMoveMode.FireCFrameChanged)
end
return Mother
