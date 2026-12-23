-- One rider's side of the egg run: steal it, warm it, don't drop it, get it home. DESIGN.md has the rules and why.
-- What you need to know is on the egg: lights for its warmth, a bubble for what it wants.
local Park, Engine = game:GetService("ReplicatedStorage").Park, game:GetService("ReplicatedStorage").Engine
local TweenService = game:GetService("TweenService")
local Units, Eggs = require(Park.Units), require(Park.Eggs)
local Creatures, Mother, Meshes = require(script.Parent.Creatures), require(script.Parent.Mother), require(script.Parent.Meshes)
local Sparks = require(script.Parent.Sparks)
local step = require(Engine.sim.step)
local S = Units.studs
local Heist = {}
Heist.__index = Heist
local INK, WHITE, GOLD = Color3.fromRGB(42, 39, 68), Color3.fromRGB(255, 250, 242), Color3.fromRGB(255, 212, 64)
local FONT = Font.fromEnum(Enum.Font.FredokaOne)
local SIZE = 0.7 -- an egg on a rack
local function smooth(a, b, x) local t = math.clamp((x - a) / (b - a), 0, 1) return t * t * (3 - 2 * t) end
local function make(class, props, parent)
	local o = Instance.new(class)
	for k, v in props do o[k] = v end
	o.Parent = parent
	return o
end
-- Labels in the world are sized in pixels, so a phone gets smaller ones: never so small they cannot be read.
local K = math.clamp(workspace.CurrentCamera.ViewportSize.Y / 640, 0.68, 1.2)
local function px(size) return math.max(14, math.round(size * K)) end
local function words(parent, size, color, place)
	local t = make("TextLabel", { BackgroundTransparency = 1, Size = UDim2.fromScale(1, 1), FontFace = FONT, TextSize = if parent:IsA("SurfaceGui") then size else px(size), TextColor3 = color, Text = "" }, parent)
	for k, v in place or {} do t[k] = v end
	return t
end
local function anchor(name)
	return make("Part", { Name = name, Anchored = true, CanCollide = false, CanQuery = false, CanTouch = false, CastShadow = false, Transparency = 1, Size = Vector3.one * 0.2 }, workspace)
end
local function board(at, w, h, up, far)
	return make("BillboardGui", { Adornee = at, Size = UDim2.fromOffset(w * K, h * K), StudsOffsetWorldSpace = Vector3.new(0, up, 0), MaxDistance = far or 300, LightInfluence = 0, AlwaysOnTop = false }, at)
end
--- The harbour: where the dragons live and what can be bought. The nests' plinths are placed by art/world/course.mjs.
local function roostAt(key)
	local family, grade = math.ceil(key / 4), (key - 1) % 4 + 1
	return ({ 0.6, -2.9, 26, 29.5 })[family], -990 - (grade - 1) * 5.6
end
local SHOP = { { -20, -1019 }, { -13, -1019 }, { -6, -1019 }, { 10, -1019 }, { 17, -1019 }, { 24, -1019 } }

function Heist.new(kit)
	-- kit: course, paths, ride, input, hud, effects, audio, remote, me, rigs
	local self = setmetatable(kit, Heist)
	self.sparks = Sparks.new()
	self.mother = Mother.new(self.course, self.paths, self.audio)
	self.you = { coins = 0, roost = {}, levels = {}, riding = 0, runs = 0, streak = 0 }
	self.nests, self.loose, self.riders, self.pops, self.batch, self.done, self.babies, self.waiting = {}, {}, {}, {}, {}, {}, {}, {}
	self.wob, self.wobV = Vector3.zero, Vector3.zero
	self.state = "free"
	-- the bubble over the egg
	self.tag = anchor("EggTag")
	local b = board(self.tag, 236, 80, 0, 120)
	b.Enabled, b.SizeOffset = false, Vector2.new(0.5, 0) -- it hangs from its left edge, so it never covers the rider
	local f = make("Frame", { Size = UDim2.fromScale(1, 1), BackgroundColor3 = WHITE, BorderSizePixel = 0 }, b)
	make("UICorner", { CornerRadius = UDim.new(0, 16) }, f)
	make("UIStroke", { Thickness = 3, Color = INK }, f)
	local tip = make("Frame", { Size = UDim2.fromOffset(18, 18), Position = UDim2.new(0, 0, 0.62, 0), AnchorPoint = Vector2.new(0.5, 0.5), Rotation = 45, BackgroundColor3 = WHITE, BorderSizePixel = 0, ZIndex = 0 }, f)
	self.want = words(f, 30, INK, { Size = UDim2.fromScale(0.9, 0.5), Position = UDim2.fromScale(0.05, 0.07), ZIndex = 2 })
	self.how = words(f, 17, Color3.fromRGB(96, 88, 128), { Size = UDim2.fromScale(1, 0.36), Position = UDim2.fromScale(0, 0.55), ZIndex = 2 })
	-- Long help shrinks to fit instead of running over the edge.
	self.how.TextScaled, self.how.Size, self.how.Position = true, UDim2.fromScale(0.9, 0.34), UDim2.fromScale(0.05, 0.55)
	make("UITextSizeConstraint", { MaxTextSize = px(17) }, self.how)
	self.want.TextScaled = true
	self.wantSize = make("UITextSizeConstraint", { MaxTextSize = px(30) }, self.want)
	self.bubble, self.grow, self.face, self.tip = b, make("UIScale", {}, f), f, tip
	-- what it is now, and what it could be
	self.nowTag = anchor("EggGrade")
	local g = board(self.nowTag, 300, 30, 0, 120)
	g.Enabled = false
	self.gradeText = words(g, 21, WHITE)
	make("UIStroke", { Thickness = 2.5, Color = INK }, self.gradeText)
	self.gradeBoard = g
	self:harbour()
	self.remote.OnClientEvent:Connect(function(what, ...) local h = self["on_" .. what]; if h then h(self, ...) end end)
	self.remote:FireServer("hello")
	return self
end

-- ---- words that jump off something and are gone
function Heist:pop(text, color, where, size)
	local p = self.pops[1]
	if #self.pops >= 5 then table.remove(self.pops, 1) else
		local a = anchor("Pop")
		local b = board(a, 420, 60, 0, 200)
		local t = words(b, 34, WHITE)
		p = { part = a, text = t, edge = make("UIStroke", { Thickness = 3, Color = INK }, t), scale = make("UIScale", {}, t) }
	end
	table.insert(self.pops, p)
	p.text.Text, p.text.TextColor3, p.text.TextSize, p.t, p.follow = text, color or WHITE, px(size or 34), 0, where == nil
	p.at = where or Vector3.zero
	p.scale.Scale = 0.3
	p.rank = 0
	for _, q in self.pops do if q ~= p and q.t and q.t < 0.8 then q.rank += 1 end end
end
local function float(self, dt, home)
	for _, p in self.pops do
		if not p.t then continue end
		p.t += dt
		local k = p.t
		p.scale.Scale = if k < 0.12 then 0.3 + k / 0.12 * 0.95 else math.max(1, 1.25 - (k - 0.12) * 2)
		local a = smooth(0.8, 1.15, k)
		p.text.TextTransparency, p.edge.Transparency = a, a
		p.part.Position = (if p.follow then home else p.at) + Vector3.new(0, 1.6 + k * 1.5 + p.rank * 2.1, 0)
	end
end

-- ---- the harbour: roost and shop
function Heist:harbour()
	self.pads = {}
	for i, u in Eggs.upgrades do
		local x, z = SHOP[i][1], SHOP[i][2]
		local y = self.course:heightAt(x, z, 1e9)
		local disc = make("Part", { Name = "Pad", Shape = Enum.PartType.Cylinder, Anchored = true, CanCollide = false, CanQuery = false, CanTouch = false, CastShadow = false, Material = Enum.Material.SmoothPlastic, Color = INK, Size = Vector3.new(0.05, 4.6, 4.6) * S, CFrame = CFrame.new(Units.at(x, y + 0.05, z)) * CFrame.Angles(0, 0, math.pi / 2) }, workspace)
		local ring = make("Part", { Name = "Fill", Shape = Enum.PartType.Cylinder, Anchored = true, CanCollide = false, CanQuery = false, CanTouch = false, CastShadow = false, Material = Enum.Material.Neon, Color = GOLD, Size = Vector3.new(0.05, 0.2, 0.2) * S, CFrame = CFrame.new(Units.at(x, y + 0.08, z)) * CFrame.Angles(0, 0, math.pi / 2) }, workspace)
		-- The board is modelled scenery (art/world/course.mjs); the words are painted on it here.
		local face = make("Part", { Name = "Words", Anchored = true, CanCollide = false, CanQuery = false, CanTouch = false, CastShadow = false, Transparency = 1, Size = Vector3.new(3.42, 1.14, 0.02) * S, CFrame = CFrame.new(Units.at(x, self.course.hf:heightAt(x, z - 3) + 1.3 * 1.9, z - 3 + 0.17 * 1.9 + 0.12)) * CFrame.Angles(0, math.pi, 0) }, workspace)
		local f = make("SurfaceGui", { Face = Enum.NormalId.Front, SizingMode = Enum.SurfaceGuiSizingMode.PixelsPerStud, PixelsPerStud = 40, LightInfluence = 0.3, MaxDistance = 260 }, face)
		local name = words(f, 58, WHITE, { Size = UDim2.fromScale(1, 0.4), Position = UDim2.fromScale(0, 0.05) })
		local say = words(f, 27, WHITE, { Size = UDim2.fromScale(1, 0.2), Position = UDim2.fromScale(0, 0.42) })
		local price = words(f, 46, GOLD, { Size = UDim2.fromScale(1, 0.32), Position = UDim2.fromScale(0, 0.63) })
		for _, t in { name, say, price } do make("UIStroke", { Thickness = 4, Color = INK }, t) end
		name.Text, say.Text = u.name, u.say
		self.pads[i] = { x = x, z = z, u = u, ring = ring, price = price, fill = 0 }
	end
end
function Heist:restock()
	for _, p in self.pads do
		local level = self.you.levels[p.u.id] or 0
		local cost = p.u.prices[level + 1] or (p.u.loop and p.u.prices[1])
		p.cost = cost
		p.price.Text = if cost then `{if p.u.loop then "" else `Level {level + 1}   `}{cost} coins` else "All yours"
		p.price.TextColor3 = if not cost then Color3.fromRGB(120, 230, 140) elseif self.you.coins >= cost then GOLD else Color3.fromRGB(240, 130, 120)
	end
end
function Heist:shop(s, dt)
	if s.z > -960 then return end
	for _, p in self.pads do
		local on = (s.x - p.x) ^ 2 + (s.z - p.z) ^ 2 < 2.4 * 2.4
		if not on then p.used = nil end
		local can = on and s.speed < 4 and p.cost and self.you.coins >= p.cost and not p.used
		p.fill = math.clamp(p.fill + (if can then dt / 0.7 else -dt * 3), 0, 1)
		p.ring.Size = Vector3.new(0.05, 0.2 + 4.2 * p.fill, 0.2 + 4.2 * p.fill) * S
		if p.fill >= 1 then p.fill, p.used = 0, true; self.remote:FireServer("buy", p.u.id) end
		if on and s.speed < 4 and p.cost and self.you.coins < p.cost and not p.told then p.told = true; self:pop(`{p.cost - self.you.coins} coins short`, Color3.fromRGB(255, 160, 150)) elseif not on then p.told = nil end
	end
	-- Stop beside one of your dragons and it is the one that rides with you.
	for key in self.you.roost do
		local k = tonumber(key)
		local x, z = roostAt(k)
		if s.speed < 4 and (s.x - x) ^ 2 + (s.z - z) ^ 2 < 7 and k ~= self.you.riding and not self.picking then
			self.picking = true
			self.remote:FireServer("ride", k)
			self:pop(`{Eggs.families[math.ceil(k / 4)].baby} rides with you`, WHITE)
			task.delay(1.5, function() self.picking = nil end)
		end
	end
end
function Heist:roost(now, eye, here)
	local near = (eye - Units.at(10, 6, -1000)).Magnitude < 150 * S
	for k = 1, 16 do
		local own = self.you.roost[tostring(k)]
		-- One you have yet to hatch is a dark egg on its plinth.
		local w = self.waiting[k]
		if not own and near and not w then
			w = Creatures.egg(math.ceil(k / 4), 0.6 + 0.09 * ((k - 1) % 4))
			if w then
				local x, z = roostAt(k)
				local f = Eggs.families[math.ceil(k / 4)]
				w.shell.Color, w.mark.Color, w.heat = f.shell:Lerp(INK, 0.72), f.mark:Lerp(INK, 0.62), 0
				w:pose(CFrame.new(Units.at(x, self.course.hf:heightAt(x, z) + 0.7 * 0.8, z)) * CFrame.Angles(0, k, 0.06), nil, 0, 0, 0)
				self.waiting[k] = w
			end
		end
		if w then w.puppet:show(near and own == nil) end
		local b = self.babies[k]
		if own and near and not b then b = Creatures.baby(k, 1.5); self.babies[k] = b end
		if b then
			local on = near and own ~= nil and self.you.riding ~= k
			b.puppet:show(on)
			if on then
				local x, z = roostAt(k)
				b.base = b.base or Units.at(x, self.course.hf:heightAt(x, z) + 0.7 * 0.8, z)
				local hop = math.max(0, math.sin(now * 2.3 + k * 1.7)) ^ 6 * 0.5
				b:pose(CFrame.lookAt(b.base + Vector3.new(0, hop, 0), b.base + Vector3.new(if x < 10 then 3 else -3, 0, 2)), now + k, hop, here)
			end
		end
	end
end

-- ---- what the server says
function Heist:on_you(you)
	local before = self.you.coins
	self.you = you
	self.known = true
	self:restock()
	if self.onCoins then self.onCoins(you.coins, you.coins - before) end
	if not you.saves and not self.told then self.told = true; self:pop("Playing without saving", WHITE, nil, 24) end
end
--- A coin off the trail. The server counts it too, without saying so each time; the shop should not have to wait to hear.
function Heist:earned(n) self.you.coins = n; self:restock() end
function Heist:on_news(text) self.hud:shout(text, WHITE) end
function Heist:on_bought(id, level)
	self.audio:chime(3)
	for _, u in Eggs.upgrades do if u.id == id then self:pop(if u.loop then u.name .. "!" else `{u.name} level {level}!`, GOLD) end end
end
function Heist:on_egg(egg)
	if not egg then self.egg = nil return end
	if self.egg and self.egg.id == egg.id then return end
	-- The server decides what it was. It nearly always agrees with what the nest showed.
	local had = self.egg
	self.egg = egg
	if had and had.family == egg.family then
		-- Warmth won in the moment it took to hear back is kept.
		egg.notches = math.max(egg.notches, had.notches or 0)
	end
	self:mount(egg)
	if not had then
		-- Picked up off the trail: she is already awake.
		self.mother:wake(egg.family, true, 0.5, self.you.streak, self.you.runs < 1)
		self.audio:grab(false)
		self.mark = nil
		self.craved = self.craved or 1
		if not self.craving then self:crave() end
		self:pop(if egg.owner == self.me.UserId then "Got it back!" else "Finders keepers!", GOLD, nil, 40)
	end
end
function Heist:on_loose(e)
	if self.loose[e.id] then return end
	local p = Units.at(e.at[1], e.at[2], e.at[3])
	local egg = Creatures.egg(e.family, 0.8)
	local beam = make("Part", { Name = "Beam", Shape = Enum.PartType.Cylinder, Anchored = true, CanCollide = false, CanQuery = false, CanTouch = false, CastShadow = false, Material = Enum.Material.Neon, Transparency = 0.5, Color = Eggs.families[e.family].shell, Size = Vector3.new(34, 1.3, 1.3), CFrame = CFrame.new(p + Vector3.new(0, 19, 0)) * CFrame.Angles(0, 0, math.pi / 2) }, workspace)
	local a = anchor("Loose")
	a.Position = p
	local b = board(a, 260, 56, 5.4, 700)
	local mine = e.owner == self.me.UserId
	local t = words(b, 24, if mine then GOLD else WHITE)
	make("UIStroke", { Thickness = 3, Color = INK }, t)
	self.loose[e.id] = { free = e.free, egg = egg, e = e, at = p, beam = beam, tag = a, text = t, mine = mine, born = os.clock(), from = if mine then self.fell else nil, asked = 0 }
end
function Heist:on_free(id, at) if self.loose[id] then self.loose[id].free = at end end
function Heist:on_gone(id, why)
	local l = self.loose[id]
	if not l then return end
	self.loose[id] = nil
	if l.egg then l.egg:destroy() end
	l.beam:Destroy()
	l.tag:Destroy()
	if l.mine and why == "home" then
		self.hud:shout("She took the egg home", Units.tints.red)
		-- Unless there is already another one aboard, and she is after that.
		if not self.egg then self.mother:rest() end
	end
end
function Heist:on_hatched(h) self.result = h end

-- ---- stealing
function Heist:mount(egg)
	if self.rack then self.rack:destroy() end
	self.rack = Creatures.egg(egg.family, SIZE, true)
	self.state = "carry"
	self.gradeText.Text = ""
	self:tell(0)
end
function Heist:grab(i, s, quiet)
	local n = self.nests[i]
	if not n or not n.family then return end
	self.remote:FireServer("steal", i)
	local warm = (self.you.levels.blanket or 0) + (if n.gold then Eggs.gold else 0)
	self.egg = { family = n.family, notches = warm, gold = n.gold }
	table.clear(self.done)
	table.clear(self.batch)
	self.mark = nil
	self:mount(self.egg)
	self.onRoad = i == 1
	-- It flies from the nest to the rack.
	self.hop = { from = n.top, t = 0 }
	n.back = os.clock() + 7
	self.mother:wake(n.family, quiet, (self.you.levels.tyres or 0) * 0.6, self.you.streak, self.you.runs < 1)
	self.audio:grab(quiet)
	self:pop(if quiet then "Quiet grab!" else "Got it!", if quiet then Color3.fromRGB(150, 235, 255) else GOLD, nil, 40)
	self.woke = os.clock() + 0.9
	self.craved = 0
	self:crave()
end
function Heist:nestwork(s, now, dt, mine)
	local order, gold, turn = Eggs.clutchAt(workspace:GetServerTimeNow())
	local reach = nil
	for i, at in Eggs.nests do
		local n = self.nests[i]
		if not n then
			local y = self.course.hf:heightAt(at.x, at.z)
			n = { top = Units.at(at.x, y + 0.55, at.z), y = y }
			local a = anchor("NestTag")
			a.Position = n.top
			local b = board(a, 260, 74, 6.4, 260)
			n.name = words(b, 30, WHITE, { Size = UDim2.fromScale(1, 0.55) })
			n.more = words(b, 19, GOLD, { Size = UDim2.fromScale(1, 0.4), Position = UDim2.fromScale(0, 0.55) })
			for _, t in { n.name, n.more } do make("UIStroke", { Thickness = 2.5, Color = INK }, t) end
			self.nests[i] = n
		end
		local family = Eggs.offer(order[i], self.you.roost)
		if n.family ~= family or n.turn ~= turn then
			if n.egg then n.egg:destroy() end
			n.egg = Creatures.egg(family, 1.15)
			if n.egg then
				n.family, n.turn, n.gold = family, turn, gold == i
				local f = Eggs.families[family]
				n.name.Text = f.name .. " egg"
				n.name.TextColor3 = f.glow
				n.more.Text = if n.gold then "Golden nest: starts warm" elseif family < order[i] then `{Eggs.families[order[i]].name}: bring {Eggs.families[order[i]].open.dragons} home first` else ""
			end
		end
		if not n.egg then continue end
		local there = os.clock() > (n.back or 0)
		n.egg.puppet:show(there)
		local lift = if there then math.sin(now * 1.6 + i) * 0.04 else 0
		if there then n.egg:pose(CFrame.new(n.top + Vector3.new(0, lift, 0)) * CFrame.Angles(math.sin(now * 2 + i) * 0.05, now * 0.3, math.cos(now * 1.7 + i) * 0.05), nil, if n.gold then 4 else 1, 0, now) end
		if self.state == "free" and there and not self.egg then
			local dx, dz = at.x - s.x, at.z - s.z
			local d = math.sqrt(dx * dx + dz * dz)
			-- An arm goes out as the nest comes near. Grab when you like; ride past and it grabs for you.
			if d < Eggs.reach + 4 and s.y > 190 then
				local quietNow = self.mother:breath() < 0
				n.more.Text = if quietNow then "Now! She is breathing in" else "Wait for it..."
				n.more.TextColor3 = if quietNow then Color3.fromRGB(150, 235, 255) else WHITE
				reach = { at = n.top + Vector3.new(0, 1.2, 0), k = smooth(Eggs.reach + 3, 3.5, d) }
				local passed = self.near == i and d > (self.was or 1e9) and d < Eggs.reach
				if d < Eggs.reach and (self.input:hit("trick") or passed) and self.known then
					self.input:take("trick")
					self:grab(i, s, quietNow)
				end
				self.near, self.was = i, d
			elseif self.near == i then self.near, self.was = nil, nil end
		end
	end
	if mine then mine.reach = if self.hop and self.hop.t < 0.35 then { at = self.hop.from, k = 1 - self.hop.t / 0.35 } else reach end
end

-- ---- warmth
function Heist:crave()
	local n = Eggs.count(self.you.roost)
	local pool = {}
	-- Royal Road stays on the ground: it asks for what can be done there.
	local low = self.onRoad and { Drift = true, Manual = true, Barspin = true, ["180"] = true }
	for _, c in Eggs.cravings do if c.from <= n and (not low or low[c.trick]) and (not self.craving or c.trick ~= self.craving.trick) then table.insert(pool, c) end end
	-- Very first egg: ask for the easiest thing there is.
	self.craving = if self.you.runs == 0 and self.craved == 0 then Eggs.cravings[1] else pool[math.random(#pool)]
	self.craved += 1
	self.shown, self.saying = os.clock(), nil
end
local ALARM = {
	duck = { say = "Duck!", keys = "Hold Shift", touch = "Hold DIVE" },
	fire = { say = "Fire! Go round!", keys = "Or hop it: Space", touch = "Or hop it: HOP" },
	shake = { say = "She's on us!", keys = "Any trick shakes her off", touch = "Any trick shakes her off" },
}
--- The egg does the talking: usually what it would like, and now and then what is about to get it.
function Heist:speak(alarm)
	local line = ALARM[alarm] or self.craving
	if line == self.saying then return end
	self.saying, self.alarm = line, alarm
	self.want.Text, self.how.Text = line.say, if self.touch then line.touch else line.keys
	self.face.BackgroundColor3 = if alarm then Units.tints.red else WHITE
	self.tip.BackgroundColor3 = self.face.BackgroundColor3
	self.want.TextColor3, self.how.TextColor3 = if alarm then WHITE else INK, if alarm then WHITE else Color3.fromRGB(96, 88, 128)
	self.grow.Scale = if alarm then 1.35 else self.grow.Scale
end
local SPIN = { ["180"] = 1, ["360"] = 2, ["540"] = 3, ["720"] = 4, ["900"] = 5, ["1080"] = 6 }
local function feeds(trick, want)
	if trick == want or trick == "Double " .. want then return true end
	return SPIN[trick] ~= nil and SPIN[want] ~= nil and SPIN[trick] >= SPIN[want]
end
--- What is in the air right now, in notches, if it lands. Drawn as lights flashing on the egg.
function Heist:pending(s)
	if s.mode ~= "air" then return 0 end
	local k, sum = s.trick, 0
	for _, p in k.pending do sum += if self.done[p.name] then 1 else Eggs.warmth[p.name] or 0 end
	local half, flips = math.round(math.abs(k.yaw) / math.pi), math.round(math.abs(k.pitch) / (2 * math.pi))
	if half > 0 then sum += math.min(5, half + 1) end
	if flips > 0 then sum += if flips > 1 then 5 else 3 end
	return sum
end
function Heist:warm(list, s, free)
	local e = self.egg
	if not e or #list == 0 then return end
	-- The same bit of hill does not pay twice.
	if not free and self.mark and s.z > self.mark - Eggs.step then return end
	local sum, best, fed = 0, nil, false
	for _, name in list do
		local worth = Eggs.warmth[name] or 0
		if worth == 0 then continue end
		local again = self.done[name]
		if self.craving and not fed and feeds(name, self.craving.trick) then
			fed = true
			worth += Eggs.craving
		elseif again then worth = 1 end
		self.done[name] = true
		sum += worth
		if not best or worth > best[2] then best = { name, worth, again } end
	end
	if sum == 0 then return end
	if not free then self.mark = s.z end
	local before = e.notches
	if self.mother:shake(6 + sum * 4) then
		sum += 1
		self:pop("Close call!", Color3.fromRGB(150, 235, 255), nil, 38)
		self.audio:roar(0.5)
	end
	e.notches = math.min(Eggs.notches, before + math.min(8, sum) * Eggs.heat(e.family))
	self.remote:FireServer("warm", e.notches)
	local got = math.min(8, sum)
	if e.notches > before then self:pop(`+{got}  {best[1]}`, if fed then Color3.fromRGB(255, 170, 215) elseif best[3] then WHITE else GOLD, nil, if got >= 4 then 42 else 34) end
	if fed then
		self.audio:chime(2)
		self:crave()
	else self.audio:warm(e.notches) end
	self:tell(before)
end
--- Has the server counted fewer lights than there are on the egg? It wears what it knows on the avatar.
function Heist:behind()
	local c = self.me.Character
	local code = c and c:GetAttribute("Egg")
	return code ~= nil and self.egg ~= nil and self.egg.id ~= nil and code % 100 < math.floor(self.egg.notches + 0.001)
end
--- Say what would hatch now and how far the next one is. A new grade is a moment.
function Heist:tell(before)
	local e = self.egg
	local g = Eggs.gradeAt(e.notches)
	local grade, nextUp = Eggs.grades[g], Eggs.grades[g + 1]
	local baby = Eggs.families[e.family].baby
	self.gradeText.Text = if nextUp then `{grade.name}  ·  next {nextUp.name}` else `Legendary {baby}! Get it home`
	self.gradeText.TextColor3 = grade.color
	self.toldAt = os.clock()
	if g > Eggs.gradeAt(before) and before > 0 or (g > 1 and before == 0 and e.notches > 0 and self.state == "carry" and self.mark) then
		self.hud:shout(grade.name .. "!", grade.color)
		self.audio:chime(g)
		self.flash = 1
	end
end

--- Everything the physics says happened.
function Heist:event(e, s)
	local k = e.type
	if self.state ~= "carry" or not self.egg then
		if k == "bail" or k == "land" then table.clear(self.batch) end
		return
	end
	if k == "trick" then table.insert(self.batch, e.name)
	elseif k == "land" then
		local list = table.clone(self.batch)
		table.clear(self.batch)
		if e.grade == "sketchy" then if #list > 0 then self:pop("Sketchy", Color3.fromRGB(255, 190, 150)) end return end
		if #list == 0 and s.airT > 1.3 and e.grade ~= "slam" then list = { "Big air" } end
		self:warm(list, s)
	elseif k == "bounce" then
		-- Off the canvas without ever touching the ground: whatever was done on the way here counts.
		local list = table.clone(self.batch)
		table.clear(self.batch)
		self:warm(if #list > 0 then list else { "Bounce" }, s)
	elseif k == "latch" then
		local list = table.clone(self.batch)
		table.clear(self.batch)
		table.insert(list, "Grind")
		self:warm(list, s)
	elseif k == "driftBoost" then self:warm({ "Drift" }, s)
	elseif k == "railSnap" then self:warm({ "Rail slide" }, s)
	elseif k == "bail" then self:drop(s) end
end

-- ---- dropping it
--- It bounces on down the trail and stops where the rider can get it: never in the canyon, never in the sea.
function Heist:drop(s)
	local e = self.egg
	if not e then return end
	table.clear(self.batch)
	local name, i, off = self.mother:trail(s.x, s.z)
	local x, z = self.mother:along(name, i, 16)
	if name == "jumps" and z and z < -388 and z > -446 then z = -452; x = 24 end
	if not x or off > 45 then
		local safe = self.ride.marks[#self.ride.marks]
		x, z = safe.x, safe.z
	end
	local y = self.course:heightAt(x, z, s.y + 40)
	self.fell = { p = Units.at(s.x, s.y + 1, s.z) }
	self.remote:FireServer("drop", x, y, z)
	self.egg, self.state, self.lost = nil, "free", true
	if self.rack then self.rack:destroy(); self.rack = nil end
	self.back = nil
	self.hud:shout("Egg overboard!", Units.tints.orange)
	self.audio:crack(0.7)
	self.mother:rest()
	self:tellTime()
end
--- The time on the clock waits for the egg to hatch. With no egg left there is nothing to wait for.
function Heist:tellTime() if self.after then self.after(); self.after = nil end end
function Heist:strays(s, now, dt)
	local reach = 3.6 + (self.you.levels.arms or 0) * 1.3
	for id, l in self.loose do
		local age = os.clock() - l.born
		local at = l.at
		local spin = 0
		if l.from and age < 1.7 then
			-- Four bounces, each smaller than the last.
			local k = age / 1.7
			local flat = l.from.p:Lerp(l.at, 1 - (1 - k) ^ 1.6)
			local b = math.abs(math.cos(k ^ 0.8 * math.pi * 3.5)) * (1 - k) ^ 1.3 * 4.6
			at = Vector3.new(flat.X, math.max(self.course:heightAt(flat.X / S, flat.Z / S, flat.Y / S + 6) * S, l.at.Y - 60) + b, flat.Z)
			spin = -(1 - k) ^ 1.6 * 16
			if math.floor(k * 4) ~= l.knock then l.knock = math.floor(k * 4); self.audio:crack(0.25) end
		end
		if l.egg then l.egg:pose(CFrame.new(at + Vector3.new(0, 1.2, 0)) * CFrame.Angles(spin, now * 0.8, math.sin(now * 5) * 0.12) * CFrame.new(0, -1.2, 0), nil, l.e.notches, 0, now) end
		l.beam.Transparency = 0.45 + math.sin(now * 5) * 0.12
		local d = (Units.at(s.x, s.y, s.z) - l.at).Magnitude / S
		local left = l.free and l.free - workspace:GetServerTimeNow()
		local open = l.e.family ~= 1 and left ~= nil and left <= 0
		l.text.Text = if l.mine then (if open then `Your egg! Anyone can grab it` elseif left then `Your egg!  {math.ceil(left)}` else "Your egg!") elseif open then `{Eggs.families[l.e.family].name} egg: grab it!` else `{l.e.name}'s egg`
		if not self.egg and s.mode ~= "bail" and d < reach and (l.mine and age > 1.2 or open) and os.clock() - l.asked > 0.6 then
			l.asked = os.clock()
			self.remote:FireServer("take", id)
			self.hop = { from = l.at, t = 0 }
		end
	end
	-- Riding again: from here the clock runs.
	if self.lost and s.mode ~= "bail" and s.speed > 3 then self.lost = nil; self.remote:FireServer("back") end
end

-- ---- hatching
--- What came out, hung in the air over it.
function Heist:card(at, title, color, line, pay, opens)
	local a = anchor("Card")
	a.Position = at + Vector3.new(0, 7, 0)
	local b = board(a, 460, if opens then 176 else 136, 0, 400)
	local f = make("Frame", { Size = UDim2.fromScale(1, 1), BackgroundTransparency = 1 }, b)
	local function line_(text, size, tint, y)
		local t = words(f, size, tint, { Size = UDim2.new(1, 0, 0, px(size) + 6), Position = UDim2.fromOffset(0, y * K), Text = text })
		make("UIStroke", { Thickness = 3, Color = INK }, t)
	end
	line_(title, 50, color, 0)
	line_(line, 25, WHITE, 56)
	line_(`+{pay} coins`, 30, GOLD, 86)
	if opens then line_(`{opens.name} eggs are open to you!`, 25, opens.glow, 126) end
	local s = make("UIScale", { Scale = 0.2 }, f)
	TweenService:Create(s, TweenInfo.new(0.45, Enum.EasingStyle.Back), { Scale = 1 }):Play()
	self.sign = a
end
function Heist:arrive(s)
	self.state, self.t, self.result = "hatch", 0, nil
	self.mother:rest()
	self.bubble.Enabled, self.gradeBoard.Enabled = false, false
	-- The server hatches what it knows about, so anything it has yet to hear goes first.
	if self:behind() then
		self.remote:FireServer("warm", self.egg.notches)
		task.delay(0.35, function() self.remote:FireServer("hatch") end)
	else self.remote:FireServer("hatch") end
	-- Roll to a stop while everybody watches the egg.
	self.ride.auto = function(b, out) out.steer, out.up, out.down, out.pitch, out.heavy, out.light, out.trick, out.style, out.lightPressed, out.trickPressed, out.stylePressed = 0, 0, if b.speed > 1.5 then 1 else 0, 0, 0, false, false, false, false, false, false end
	self.audio:heart()
end
function Heist:hatching(s, d, dt, now, mine, cam)
	self.t += dt
	-- However fast the finish was, it stops on the quay.
	local slow = math.exp(-dt * 1.9)
	s.speed, s.vx, s.vz = s.speed * slow, s.vx * slow, s.vz * slow
	local t, rack = self.t, mine and mine.rack
	if not rack then return end
	local egg = self.egg
	local centre = rack * Vector3.new(0, 1.3, 0)
	if self.sign then self.sign.Position = centre + Vector3.new(0, 7, 0) end
	-- The camera swings round to the side, close, low, and holds.
	local a = d.heading + 0.5 + 0.75 * smooth(0, 1.6, t)
	local want = centre + Vector3.new(math.sin(a), 0, math.cos(a)) * (5.4 - 0.9 * smooth(0, 2, t)) * S + Vector3.new(0, 1.35 * S, 0)
	self.view = { cf = CFrame.lookAt(want, centre + Vector3.new(0, 0.5 + 2.2 * smooth(1.7, 2.5, t), 0)), k = smooth(0, 0.7, t) }
	if t < 2 then
		-- Shaking, harder and harder, lit from inside. Three knocks.
		local hard = smooth(0.3, 2, t)
		if self.rack then self.rack:pose(rack * CFrame.Angles(math.sin(t * 34) * 0.17 * hard, 0, math.cos(t * 41) * 0.15 * hard) * CFrame.new(0, math.max(0, math.sin(t * 9)) * hard * 0.4, 0), rack, egg.notches, 0, now) end
		for i, at in { 0.7, 1.2, 1.6 } do if t > at and (self.knock or 0) < i then self.knock = i; self.audio:crack(0.3 + i * 0.12); self.sparks:shell(centre, Eggs.families[egg.family].shell, 5) end end
	elseif not self.born and self.result then
		local h = self.result
		self.born = Eggs.key(h.family, h.grade)
		self.knock = nil
		if self.rack then self.rack:destroy(); self.rack = nil end
		self.sparks:shell(centre, Eggs.families[h.family].shell, 34)
		self.effects:confetti(s)
		self.audio:hatch(h.grade)
		self.halves = {}
		for _, half in { "EggHalfTop", "EggHalfBottom" } do local p = Meshes.clone(half, rack, SIZE, Eggs.families[h.family].shell); if p then p.Parent = workspace; table.insert(self.halves, p) end end
		if self.pal then self.pal:destroy(); self.pal = nil end
		self.star = Creatures.baby(self.born, 1)
		self.bornAt = t
		local g, f = Eggs.grades[h.grade], Eggs.families[h.family]
		self:card(centre, `{g.name} {f.baby}`, g.color, if h.fresh then "New dragon!" else `You have {h.count}`, h.pay, h.opens and Eggs.families[h.opens])
	elseif not self.born and t > 5 then return self:finish() -- the server never agreed: let them ride
	end
	if self.born then
		local k = t - self.bornAt
		for i, p in self.halves do
			local side = if i == 1 then 1 else -1
			p.CFrame = rack * CFrame.new(side * k * 5, (4.2 * k - 9 * k * k) * (if i == 1 then 1.6 else 0.8), 0) * CFrame.Angles(k * 7, 0, side * k * 9)
			p.Transparency = smooth(0.4, 0.9, k)
		end
		if self.star then
			-- Pops out bigger than it should be, settles, looks about, and sneezes.
			local pop = 1 + math.exp(-k * 5) * math.cos(k * 15) * 0.5
			local up = math.max(0, 5.2 * k - 9 * k * k) + smooth(1.3, 2.2, k) * 2.2
			self.star:pose(rack * CFrame.new(0, up + (pop - 1) * 0.6, 0) * CFrame.Angles(0, -0.9, 0), now, smooth(1.2, 1.6, k), cam.CFrame.Position)
			if k > 0.95 and not self.sneezed then self.sneezed = true; self.audio:sneeze(); self.sparks:sneeze(self.star.puppet.cfs[1].Position + Vector3.new(0, 1.6, 0), Eggs.families[self.star.family].glow) end
		end
		if k > 3.1 or (k > 1 and (self.input:hit("light") or self.input:hit("trick"))) then self:finish() end
	end
end
function Heist:finish()
	self.state, self.view, self.ride.auto, self.egg = "free", nil, nil, nil
	if self.rack then self.rack:destroy(); self.rack = nil end
	for _, p in self.halves or {} do p:Destroy() end
	if self.star then
		if self.you.riding == self.star.key then self.pal = self.star; self.palAt = self.star.puppet.cfs[1].Position else self.star:destroy() end
	end
	self.halves, self.star, self.born, self.sneezed, self.knock = nil, nil, nil, nil, nil
	self.ride.chase:cut()
	if self.sign then self.sign:Destroy(); self.sign = nil end
	if self.after then self.after(); self.after = nil elseif self.you.runs <= 2 then self.hud:shout("Cable car up for another!", WHITE) end
end

-- ---- what everybody carries, seen on every bike
function Heist:others(dt, now)
	for player, r in self.rigs do
		local o = self.riders[player]
		if not o then o = {}; self.riders[player] = o end
		local c = r.rig.character
		local rack = r.rig.rack
		if not c or not rack then continue end
		local dragon = c:GetAttribute("Dragon")
		if player == self.me then dragon = if self.you.riding > 0 and self.state ~= "hatch" then self.you.riding else nil end
		if player ~= self.me then
			local code = c:GetAttribute("Egg")
			local family = code and math.floor(code / 100)
			if o.family ~= family then if o.egg then o.egg:destroy() end; o.egg = if family then Creatures.egg(family, SIZE, true) else nil; o.family = if o.egg or not family then family else nil end
			if o.egg then o.egg:pose(rack, rack, code % 100, 0, now) end
		end
		-- The dragon flies at your shoulder, never between you and the road.
		local pal = if player == self.me then self.pal else o.pal
		if pal and pal.key ~= dragon then pal:destroy(); pal = nil end
		if dragon and not pal then pal = Creatures.baby(dragon, 0.85) end
		if player == self.me then self.pal = pal else o.pal = pal end
		if pal then
			local h = r.rig.facing or 0
			local f = Vector3.new(-math.sin(h), 0, -math.cos(h))
			local want = rack.Position + f:Cross(Vector3.yAxis) * -2.3 * S + f * 3.6 * S + Vector3.new(0, 0.95 * S + math.sin(now * 3.1) * 0.5, 0)
			local at = if player == self.me then self.palAt else o.palAt
			at = if not at or (at - want).Magnitude > 60 then want else at:Lerp(want, 1 - math.exp(-dt * 9))
			if player == self.me then self.palAt = at else o.palAt = at end
			local lean = f:Cross(Vector3.yAxis):Dot(want - at)
			pal:pose(CFrame.lookAlong(at, f) * CFrame.Angles(0, 0, math.clamp(-lean * 0.12, -0.6, 0.6)), now, 1, nil)
		end
	end
	for player, o in self.riders do if not self.rigs[player] then if o.egg then o.egg:destroy() end; if o.pal then o.pal:destroy() end; self.riders[player] = nil end end
end

-- ---- every frame, after the bike has been posed
local STUDIO = game:GetService("RunService"):IsStudio()
function Heist:update(s, d, dt, now, mine, cam, touch, lift)
	self.touch = touch
	-- In Studio her side of it can be read off the player.
	if STUDIO then
		local m = self.mother
		self.me:SetAttribute("Her", string.format("%s lead %.0f at %.0f m/s, rider %.0f, %s", m.state, m.lead, m.speed or 0, s.speed, m.act and m.act.kind or "-"))
	end
	local rack = mine and mine.rack
	if self.state ~= "hatch" then self:nestwork(s, now, dt, mine) end
	self:strays(s, now, dt)
	local home = if rack then rack.Position + Vector3.new(0, 2.2, 0) else Units.at(d.x, d.y + 1.5, d.z)
	if self.woke and os.clock() > self.woke then self.woke = nil; self.audio:roar(1); self.ride.chase:punch(2.4) end

	if self.state == "carry" and self.egg and rack then
		local e = self.egg
		-- A steady manual warms it too, once in a while.
		if s.manual and s.mode == "ground" then self.wheel = (self.wheel or 0) + dt; if self.wheel > 1.2 then self.wheel = -1e9; self:warm({ "Manual" }, s) end else self.wheel = 0 end
		-- Two rewards at once, or one too soon: the server passes over the second. Say it again until it has it.
		if self:behind() then
			self.late = (self.late or 0) + dt
			if self.late > 0.6 then self.late = 0; self.remote:FireServer("warm", e.notches) end
		else self.late = 0 end
		-- The egg sits loose on its springs: it leans out of turns, hops over bumps, and shakes when she is close.
		local v = Vector3.new(d.vx, d.vy, d.vz)
		local push = if self.vel and dt > 0 then (v - self.vel) / dt else Vector3.zero
		self.vel = v
		if push.Magnitude > 90 then push = push.Unit * 90 end
		local l = rack:VectorToObjectSpace(push)
		self.wobV += (Vector3.new(l.X, l.Y, l.Z) * -0.02 * 26 - self.wob * 210 - self.wobV * 13) * math.min(dt, 0.03)
		self.wob += self.wobV * math.min(dt, 0.03)
		local fear = if self.mother.state == "chase" then 1 - smooth(4, Eggs.lead.close, self.mother.lead) else 0
		if self.mother.snatch then fear = 1 end
		local cf = rack * CFrame.new(0, math.clamp(self.wob.Y, -0.1, 0.35), 0) * CFrame.Angles(math.clamp(self.wob.Z, -0.35, 0.35) + math.sin(now * 47) * 0.05 * fear, 0, math.clamp(-self.wob.X, -0.4, 0.4) + math.cos(now * 53) * 0.05 * fear)
		if self.hop then
			self.hop.t += dt
			local k = smooth(0, 0.42, self.hop.t)
			local from = CFrame.new(self.hop.from)
			cf = from:Lerp(cf, k) + Vector3.new(0, math.sin(k * math.pi) * 3.4, 0)
			if self.hop.t > 0.42 then self.hop = nil; self.wobV += Vector3.new(0, -5, 0); self.audio:strap() end
		end
		if self.rack then self.rack:pose(cf, rack, e.notches, self:pending(s) * Eggs.heat(e.family), now) end
		self.sparks:warmth(rack.Position + Vector3.new(0, 1.2, 0), e.notches, Eggs.families[e.family].glow, dt, touch)
		-- her
		local got = self.mother:update(s, d, dt, now, true, cam.CFrame.Position)
		self.audio:chase(self.mother, dt)
		local fire = self.mother:touch(s)
		if fire == "burn" and s.immune <= 0 then self.sparks:burn(Units.at(s.x, s.y + 0.6, s.z)); step:doBail(s, self.ride.ctx, "fire")
		elseif fire == "hop" then self:warm({ "Fire hop" }, s, true) end
		if got == "taken" then
			self.stolen = Creatures.egg(e.family, SIZE)
			self.egg, self.state = nil, "free"
			if self.rack then self.rack:destroy(); self.rack = nil end
			self.remote:FireServer("snatched")
			self:tellTime()
			self.hud:shout("She got it back!", Units.tints.red)
			self.audio:roar(1)
		elseif got == "ducked" then self:warm({ "Ducked" }, s, true)
		elseif got == "clipped" then
			-- Not a crash: she knocks some of the warmth out of it, and the bike sideways.
			e.notches = math.max(0, e.notches - Eggs.clip)
			self.remote:FireServer("cool")
			self:pop("Clipped!", Color3.fromRGB(255, 150, 130), nil, 38)
			self.wobV += Vector3.new(0, 7, 0)
			self.ride.chase:punch(3)
			self.audio:crack(0.7)
			self:tell(e.notches)
		elseif got == "slipped" then self:pop("Outran her!", Color3.fromRGB(150, 235, 255), nil, 38) end
		if self.egg and s.z < Eggs.home and s.y < 30 and s.mode == "ground" and (e.id or self.offline) then self:arrive(s) end
	else
		self.vel = nil
		self.mother:update(s, d, dt, now, false, cam.CFrame.Position)
		self.audio:chase(nil, dt)
	end
	if self.stolen then
		if self.mother.claw then self.stolen:pose(self.mother.claw, nil, 0, 0, now) else self.stolen:destroy(); self.stolen = nil end
	end
	if self.state == "hatch" then self:hatching(s, d, dt, now, mine, cam) end

	-- the bubble: big when it is new, a quiet reminder after, and bright again whenever you are in the air
	local carrying = self.state == "carry" and self.egg ~= nil and not lift
	self.bubble.Enabled = carrying and self.craving ~= nil
	if carrying and self.craving then
		-- Something it has asked for a long while and not had: it changes its mind.
		if os.clock() - self.shown > 20 then self:crave() end
		local alarm = self.mother:alarm()
		self:speak(alarm)
		local fresh = alarm ~= nil or os.clock() - self.shown < 4.5
		local big = if alarm then 1.12 elseif fresh then 1 elseif s.mode == "air" then 0.86 else 0.62
		self.grow.Scale += (big - self.grow.Scale) * (1 - math.exp(-dt * 10))
		local help = fresh or self.you.runs < 4
		if self.how.Visible ~= help then
			self.how.Visible = help
			-- With no help line under it, the word fills the bubble.
			self.want.Size, self.wantSize.MaxTextSize = UDim2.fromScale(0.9, if help then 0.5 else 0.86), px(if help then 30 else 38)
		end
		-- Beside the egg, clear of the road ahead.
		self.tag.Position = home + cam.CFrame.RightVector * 3 + Vector3.new(0, 0.9, 0)
	end
	self.gradeBoard.Enabled = carrying and os.clock() - (self.toldAt or 0) < 3.4
	if self.gradeBoard.Enabled then self.nowTag.Position = rack.Position - Vector3.new(0, 1.7, 0) - Vector3.new(cam.CFrame.LookVector.X, 0, cam.CFrame.LookVector.Z).Unit * 5 end
	float(self, dt, home)
	self:shop(s, dt)
	self:others(dt, now)
	self:roost(now, cam.CFrame.Position, Units.at(d.x, d.y + 1.4, d.z))
end
--- After R, a splash or a lift ride.
function Heist:moved(why, s)
	if why == "splash" and self.egg then self:drop(s) end
	if why == "reset" and self.egg then self.mother.lead = math.max(10, self.mother.lead - 15) end
end
return Heist
