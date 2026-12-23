-- Puts the island together. A computer brings everything in over the first few seconds and keeps it,
-- because moving parts in and out mid-ride costs more than drawing them. A phone keeps only what is near:
-- whole trees close by, one cheap mesh per wood far away, and flowers only close enough to see.
local Units = require(game:GetService("ReplicatedStorage").Park.Units)
local Meshes = require(script.Parent.Meshes)
local S = Units.studs
local World = { near = 270, small = 110, keep = true, scale = 1 }
local WHITE, INK = Color3.fromRGB(255, 250, 242), Color3.fromRGB(42, 39, 68)
local QUIET = { Cloud = true, SeaS = true, SeaF = true, Spir = true }

local function frame(p) return CFrame.new(Units.at(p[2], p[3], p[4])) * CFrame.Angles(0, p[5], 0) * CFrame.Angles(p[8] or 0, 0, 0) end
local function put(p, parent, shadow)
	local part = Meshes.clone(p[1], frame(p), p[6], Units.tints[p[7]])
	if part then
		part.CastShadow = shadow
		part.Parent = parent
	end
	return part
end
-- What may fade when it stands in the way. Not arches and gates: those are for riding through.
local SOLID = { Star = true, Fini = true, Brid = true, Kick = true, Boos = true, Tram = true, Pier = true, Isle = true, Clou = true, SeaS = true, SeaF = true, Keep = true, Roof = true }
--- Does the line from a to b pass through this part's box? The box is drawn in, because trees taper.
local function between(part, a, b, pad)
	local cf, half = part.CFrame, part.Size / 2 * 0.72 + Vector3.one * pad
	local p, q = cf:PointToObjectSpace(a), cf:PointToObjectSpace(b)
	local d, t0, t1 = q - p, 0, 1
	for _, k in { "X", "Y", "Z" } do
		if math.abs(d[k]) < 1e-5 then if math.abs(p[k]) > half[k] then return false end
		else
			local u, v = (-half[k] - p[k]) / d[k], (half[k] - p[k]) / d[k]
			if u > v then u, v = v, u end
			t0, t1 = math.max(t0, u), math.min(t1, v)
			if t0 > t1 then return false end
		end
	end
	return true
end
local function rod(parent, a, b, width, color, material)
	local p = Instance.new("Part")
	p.Shape, p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.CastShadow = Enum.PartType.Cylinder, true, false, false, false, false
	p.Size, p.Color, p.Material = Vector3.new((b - a).Magnitude, width, width), color, material or Enum.Material.SmoothPlastic
	p.CFrame = CFrame.lookAt((a + b) / 2, b) * CFrame.Angles(0, math.pi / 2, 0)
	p.Parent = parent
	return p
end
local function board(parent, s)
	local p = Instance.new("Part")
	p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch, p.CastShadow, p.Transparency = true, false, false, false, false, 1
	p.Size, p.CFrame = Vector3.new(7, 1.6, 0.1) * S, CFrame.new(Units.at(s[1], s[2], s[3] + 0.72)) * CFrame.Angles(0, s[4], 0)
	local gui = Instance.new("SurfaceGui")
	gui.Face, gui.CanvasSize, gui.LightInfluence, gui.MaxDistance = Enum.NormalId.Back, Vector2.new(700, 160), 0, 900
	local t = Instance.new("TextLabel")
	t.Size, t.BackgroundTransparency, t.Text, t.TextScaled, t.TextColor3 = UDim2.fromScale(1, 1), 1, s[6], true, WHITE
	t.FontFace = Font.fromEnum(Enum.Font.FredokaOne)
	local edge = Instance.new("UIStroke")
	edge.Thickness, edge.Color, edge.Parent = 6, INK, t
	t.Parent, gui.Parent, p.Parent = gui, p, parent
end

function World.build(data, breathe)
	local root = Instance.new("Folder")
	root.Name = "Island"
	local self = setmetatable({ root = root, cells = {}, mats = {}, sails = {}, coins = {} }, { __index = World })
	local function folder(name) local f = Instance.new("Folder"); f.Name = name; f.Parent = root; return f end
	local ground, always, extra = folder("Ground"), folder("Landmarks"), folder("Rails")
	self.always, self.sea, self.wait, self.block = always, {}, {}, {}
	for _, m in data.meshes do
		if m[12] == 0 then continue end
		local p = Meshes.clone(m[1], CFrame.identity)
		if m[12] > 1 then p.Reflectance = 0.12 end
		if m[12] == 2 then table.insert(self.sea, { part = p, cf = p.CFrame }) end
		p.Parent = ground
	end
	for _, p in data.always do table.insert(self.wait, p) end
	for i, c in data.cells do self.cells[i] = { at = Units.at(c.x, 0, c.z), near = c.near, nearParts = {}, nearShown = 0, small = c.small, smallParts = {}, smallShown = 0, farId = c.far } end
	self.trees, self.plants = folder("Trees"), folder("Plants")
	self.sailList, self.cabins, self.gulls = data.sails, {}, {}
	for _, s in data.signs do board(extra, s) end
	for _, r in data.rails do
		local a, b = Units.at(r[1], r[2] - 0.2, r[3]), Units.at(r[4], r[5] - 0.2, r[6])
		rod(extra, a, b, 0.42 * S, Units.tints.yellow, Enum.Material.Metal)
		if r[2] < 9 and r[5] < 9 then for _, k in { 0.06, 0.5, 0.94 } do local p = a:Lerp(b, k); rod(extra, Vector3.new(p.X, p.Y - 1 * S, p.Z), p, 0.22 * S, INK) end end
	end
	-- The cable car, always moving.
	local line, long = {}, { 0 }
	for i, p in data.cable do line[i] = Units.at(p[1], p[2], p[3]); if i > 1 then rod(extra, line[i - 1], line[i], 0.12 * S, INK); long[i] = long[i - 1] + (line[i] - line[i - 1]).Magnitude end end
	self.line, self.long = line, long
	local pile = folder("Coins")
	for i, c in data.coins do local cf = CFrame.new(Units.at(c[1], c[2], c[3])); local p = Meshes.clone("Coin", cf, 0.9); if p then self.coins[i] = { part = p, at = cf, x = c[1], y = c[2], z = c[3], there = false } end end
	self.pile = pile
	return self
end

--- A place on the lift cable, 0 at the harbour and 1 at the top.
function World:cable(k)
	local d = k * self.long[#self.long]
	for i = 2, #self.line do if d <= self.long[i] then return self.line[i - 1]:Lerp(self.line[i], (d - self.long[i - 1]) / (self.long[i] - self.long[i - 1])), (self.line[i] - self.line[i - 1]).Unit end end
	return self.line[#self.line], (self.line[#self.line] - self.line[#self.line - 1]).Unit
end

--- Landmarks whose models have arrived since last time.
function World:settle(limit)
	local left = {}
	for _, p in self.wait do
		if limit > 0 and Meshes.parts[p[1]] then
			limit -= 1
			local part = put(p, self.always, not QUIET[string.sub(p[1], 1, 4)] and not QUIET[string.sub(p[1], 1, 5)])
			if part and not SOLID[string.sub(p[1], 1, 4)] and p[1] ~= "Dragon" and part.Size.Magnitude < 60 * S then table.insert(self.block, part) end
			if p[1] == "TrampMat" then table.insert(self.mats, { part = part, cf = part.CFrame, x = p[2], z = p[4] }) end
		else table.insert(left, p) end
	end
	self.wait = left
	if self.sailList and Meshes.parts.WindmillSails then
		for _, s in self.sailList do
			local cf = CFrame.new(Units.at(s[1], s[2], s[3])) * CFrame.Angles(0, s[4], 0) * CFrame.new(Units.at(0, 14.2, 4))
			local part = Meshes.clone("WindmillSails", cf)
			part.Parent = self.always
			table.insert(self.sails, { part = part, cf = cf, off = CFrame.new(Meshes.centers.WindmillSails) })
		end
		self.sailList = nil
	end
	if #self.cabins == 0 and Meshes.parts.Gondola then for i = 1, 9 do local c = Meshes.clone("Gondola", CFrame.identity); c.Parent = self.always; self.cabins[i] = c end end
	if #self.gulls == 0 and Meshes.parts.Gull then for i = 1, 8 do local g = Meshes.clone("Gull", CFrame.identity, 1.3); g.Parent = self.always; self.gulls[i] = g end end
	return #left
end

--- Bring one layer of a cell in or out by at most `limit` parts. Returns how many it moved.
local function flow(cell, name, want, shadow, limit, root)
	local list, parts, n, used = cell[name], cell[name .. "Parts"], cell[name .. "Shown"], 0
	if want then
		while n < #list and used < limit do
			local p = parts[n + 1]
			if p then p.Parent = root
			elseif Meshes.parts[list[n + 1][1]] then parts[n + 1] = put(list[n + 1], root, shadow)
			else break end
			n += 1
			used += 1
		end
	else
		while n > 0 and used < limit do parts[n].Parent = nil; n -= 1; used += 1 end
	end
	cell[name .. "Shown"] = n
	return used
end
--- Work on the nearest cell that is not as it should be, a few parts a frame, so nothing lands in one lump.
function World:stream(eye, all)
	local flat, k = Vector3.new(eye.X, 0, eye.Z), World.scale or 1
	if #self.wait > 0 or self.sailList or #self.cabins == 0 or #self.gulls == 0 then self:settle(if all then 1e9 else 3) end
	local best, bestD = nil, math.huge
	for _, c in self.cells do
		if c.farId and Meshes.parts[c.farId] then c.far = Meshes.clone(c.farId, CFrame.identity); c.farId = nil; c.far.Parent = self.always end
		local d = (c.at - flat).Magnitude / S
		if World.keep and not all then c.isNear, c.isSmall = true, true
		else c.isNear, c.isSmall = d < (World.near + (if c.isNear then 25 else 0)) * k, d < (World.small + (if c.isSmall then 15 else 0)) * k end
		if all then
			flow(c, "near", c.isNear, true, 1e9, self.trees)
			flow(c, "small", c.isSmall, false, 1e9, self.plants)
		elseif d < bestD and (c.nearShown ~= (if c.isNear then #c.near else 0) or c.smallShown ~= (if c.isSmall then #c.small else 0)) then
			-- A cell still waiting for a model to arrive must not hold up the others.
			if c.stuck and c.stuck > os.clock() then continue end
			best, bestD = c, d
		end
	end
	if best then
		local limit = if World.keep then 40 else 10
		local used = flow(best, "near", best.isNear, true, limit, self.trees)
		if used < limit then used += flow(best, "small", best.isSmall, false, limit - used, self.plants) end
		if used == 0 then best.stuck = os.clock() + 0.5 end
	end
	for _, c in self.cells do
		if c.far then
			local hide = if c.nearShown == #c.near then 1 else 0
			if c.far.Transparency ~= hide then c.far.Transparency = hide end
		end
	end
end

--- Fade anything between the camera and the rider, quickly out and slowly back. Only looks at what is close.
function World:clear(cam, d, dt, grinding)
	local eye, body, wheels = cam.CFrame.Position, Units.at(d.x, d.y + 1.1, d.z), Units.at(d.x, d.y + 0.3, d.z)
	-- And where all three will be in a moment, so a thing is gone before it matters.
	local on = Units.at(d.vx, d.vy, d.vz) * 0.14
	self.tick = (self.tick or 0) + 1
	self.faded = self.faded or {}
	if self.tick % 2 == 0 then
		for _, f in self.faded do f.want = false end
		local function test(part)
			if (part.Position - eye).Magnitude > 9 * S + part.Size.Magnitude / 2 then return end
			if between(part, eye, body, 0.8) or between(part, eye, wheels, 0.4) or between(part, eye + on, wheels + on, 0.8) or between(part, body, wheels + on, 0.4) then
				local f = self.faded[part]
				if not f then f = { was = part.Transparency, k = 0 }; self.faded[part] = f end
				f.want, f.hold = true, 0.08
			end
		end
		for _, c in self.cells do
			if math.abs(c.at.X - eye.X) < 95 * S and math.abs(c.at.Z - eye.Z) < 95 * S then
				-- Only what is tall enough to reach the sightline: never fences, flowers or stones.
				local tall = c.tall
				if not tall or c.tallOf ~= c.nearShown then
					tall = {}
					for i = 1, c.nearShown do local p = c.nearParts[i]; if p.Size.Y > 1.7 * S and p.Name ~= "Fence" and p.Name ~= "LampPost" then table.insert(tall, p) end end
					c.tall, c.tallOf = tall, c.nearShown
				end
				for _, p in tall do test(p) end
			end
		end
		for _, p in self.block do if not (grinding and p.Name:sub(1, 6) == "Dragon") then test(p) end end
	end
	for part, f in self.faded do
		f.hold = if f.want then 0.08 else f.hold - dt
		f.k = math.clamp(f.k + (if f.want then dt / 0.05 elseif f.hold <= 0 then -dt / 0.2 else 0), 0, 1)
		part.Transparency = f.was + (0.94 - f.was) * f.k
		if f.k == 0 and not f.want then part.Transparency = f.was; self.faded[part] = nil end
	end
end

--- Things that move by themselves. Only what is close enough to notice.
function World:animate(now, eye)
	local parts, cfs = {}, {}
	-- The tide: a hand's breadth up and down, which draws the foam along the beach.
	local tide = Vector3.new(0, math.sin(now * 0.8) * 0.16 * S - 0.1 * S, 0)
	for _, w in self.sea do table.insert(parts, w.part); table.insert(cfs, w.cf + tide) end
	for _, s in self.sails do if (s.cf.Position - eye).Magnitude < 1500 then table.insert(parts, s.part); table.insert(cfs, s.cf * CFrame.Angles(0, 0, now * 0.7) * s.off) end end
	for i, c in self.cabins do
		local at, along = self:cable((now * 0.011 + i / #self.cabins) % 1)
		if (at - eye).Magnitude < 1800 then table.insert(parts, c); table.insert(cfs, CFrame.lookAlong(at, Vector3.new(along.X, 0, along.Z)) * CFrame.new(Meshes.centers.Gondola)) end
	end
	for i, g in self.gulls do
		local a, mid = now * 0.32 + i * 0.8, if i <= 4 then Units.at(40, 34, -1050) else Units.at(190, 60, -960)
		local at = mid + Vector3.new(math.cos(a) * (90 + i * 14), math.sin(now * 0.7 + i) * 12, math.sin(a) * (90 + i * 14))
		if (at - eye).Magnitude < 1300 then table.insert(parts, g); table.insert(cfs, CFrame.lookAlong(at, Vector3.new(math.sin(a), 0, -math.cos(a))) * CFrame.Angles(0, 0, 0.35 + math.sin(now * 5 + i) * 0.14)) end
	end
	local spin = CFrame.Angles(0, now * 2.6, 0)
	for _, c in self.coins do
		local on = not c.taken
		if on ~= c.there then c.there = on; c.part.Transparency = if on then 0 else 1; if not c.part.Parent then c.part.Parent = self.pile end end
		if on and (c.at.Position - eye).Magnitude < 260 then table.insert(parts, c.part); table.insert(cfs, c.at * spin) end
	end
	if #parts > 0 then workspace:BulkMoveTo(parts, cfs, Enum.BulkMoveMode.FireCFrameChanged) end
end
return World
