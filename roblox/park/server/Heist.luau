-- The eggs, from the server's side. A rider's own machine runs their bike, so what it says about warmth is
-- checked against the clock and the place, and everything worth having is decided here.
local RS = game:GetService("ReplicatedStorage")
local Eggs = require(RS.Park.Eggs)
local Heist = {}
local riders, loose, nextId = nil, {}, 0
local remote

local function clean(egg)
	return { id = egg.id, family = egg.family, notches = egg.notches, owner = egg.owner and egg.owner.UserId, name = egg.owner and egg.owner.DisplayName, gold = egg.gold, at = egg.at,
		-- When anybody may have it, by the clock everybody shares.
		free = if egg.at and egg.free then workspace:GetServerTimeNow() + egg.free - os.clock() else nil }
end
--- What everybody can see on somebody's bike, worn by the avatar because that is what replicates to all.
local function wear(player, r)
	local c = player.Character
	if not c then return end
	c:SetAttribute("Egg", if r.egg then r.egg.family * 100 + math.floor(r.egg.notches + 0.001) else nil)
	c:SetAttribute("Dragon", if r.data.riding > 0 then r.data.riding else nil)
	c:SetAttribute("Paint", r.data.levels.paint or 0)
	c:SetAttribute("Trail", r.data.levels.trail or 0)
end
Heist.wear = wear
local function tell(player, r)
	local stats = player:FindFirstChild("leaderstats")
	if stats then stats.Coins.Value, stats.Dragons.Value = r.data.coins, (Eggs.count(r.data.roost)) end
	remote:FireClient(player, "you", { coins = r.data.coins, roost = r.data.roost, levels = r.data.levels, riding = r.data.riding, runs = r.data.runs, streak = r.streak or 0, saves = r.saves })
	wear(player, r)
end
Heist.tell = tell
local function mark(r) r.record.dirty = true end

local function gone(egg, why)
	loose[egg.id] = nil
	remote:FireAllClients("gone", egg.id, why)
	-- An egg lost is a run of deliveries over.
	local r = why == "home" and egg.owner and riders[egg.owner]
	if r and r.ready and (r.streak or 0) > 0 then r.streak = 0; tell(egg.owner, r) end
end
local function near(r, x, z, d) return r.at and (r.at.X - x) ^ 2 + (r.at.Z - z) ^ 2 < d * d end

local act = {}
function act.steal(player, r, nest)
	local n = Eggs.nests[nest]
	if r.egg or type(nest) ~= "number" or not n or not near(r, n.x, n.z, 45) then return end
	-- One egg at a time: the last one left lying about goes home.
	for _, e in loose do if e.owner == player then gone(e, "home") end end
	local order, gold = Eggs.clutchAt(workspace:GetServerTimeNow())
	local family = Eggs.offer(order[nest], r.data.roost)
	nextId += 1
	local warm = (r.data.levels.blanket or 0) + (if gold == nest then Eggs.gold else 0)
	r.egg = { id = nextId, family = family, notches = warm, owner = player, gold = gold == nest, born = os.clock(), told = 0, floor = warm }
	remote:FireClient(player, "egg", clean(r.egg))
	wear(player, r)
end
function act.warm(player, r, notches)
	local e, now = r.egg, os.clock()
	if not e or type(notches) ~= "number" or notches ~= notches or now - e.told < 0.25 then return end
	notches = math.clamp(notches, 0, Eggs.notches)
	-- Nobody warms an egg by more than one landing can, or faster than tricks can be done.
	notches = math.min(notches, e.notches + 8, e.floor + math.floor(3 + (now - e.born) * 0.7))
	if notches <= e.notches then return end
	e.told, e.notches = now, notches
	wear(player, r)
end
--- She clipped the bike: some of the warmth is gone.
function act.cool(player, r)
	local e = r.egg
	if not e then return end
	e.notches = math.max(0, e.notches - Eggs.clip)
	e.floor, e.born = e.notches, os.clock()
	wear(player, r)
end
function act.drop(player, r, x, y, z)
	local e = r.egg
	if not e then return end
	for _, v in { x, y, z } do if type(v) ~= "number" or v ~= v or math.abs(v) > 2000 then return end end
	if not r.at then return end
	-- It cannot roll further than a hill lets it.
	local d = Vector3.new(x - r.at.X, 0, z - r.at.Z)
	if d.Magnitude > 90 then x, z = r.at.X, r.at.Z end
	r.egg = nil
	e.notches = math.max(0, e.notches - math.max(1, Eggs.crash - (r.data.levels.straps or 0)))
	e.floor, e.born = e.notches, os.clock()
	e.at, e.holder = { x, y, z }, nil
	e.free = os.clock() + Eggs.keep + 3 -- until the owner says they are riding again
	e.ends = e.free + Eggs.wait
	loose[e.id] = e
	remote:FireAllClients("loose", clean(e))
	wear(player, r)
end
function act.back(player)
	for _, e in loose do
		if e.owner == player and not e.back then
			e.back = true
			e.free = os.clock() + Eggs.keep
			e.ends = e.free + Eggs.wait
			remote:FireAllClients("free", e.id, workspace:GetServerTimeNow() + Eggs.keep)
		end
	end
end
function act.take(player, r, id)
	local e = loose[id]
	if r.egg or not e or not near(r, e.at[1], e.at[3], 45) then return end
	if e.owner ~= player and (e.family == 1 or os.clock() < e.free) then return end
	gone(e, "taken")
	e.at, e.back = nil, nil
	e.floor, e.born, e.told = e.notches, os.clock(), 0
	r.egg = e
	remote:FireClient(player, "egg", clean(e))
	wear(player, r)
	if e.owner and e.owner ~= player then remote:FireClient(e.owner, "news", player.DisplayName .. " picked up your egg!") end
end
function act.snatched(player, r)
	if not r.egg then return end
	r.egg, r.streak = nil, 0
	remote:FireClient(player, "egg", nil)
	tell(player, r)
	wear(player, r)
end
function act.hatch(player, r)
	local e = r.egg
	if not e or not r.at or r.at.Z > Eggs.home + 30 then return end
	if e.owner == player and os.clock() - r.stole < Eggs.least then return end
	r.egg = nil
	local grade = Eggs.gradeAt(e.notches)
	local key = tostring(Eggs.key(e.family, grade))
	local fresh = r.data.roost[key] == nil
	local riding = if r.data.riding > 0 then (r.data.riding - 1) % 4 + 1 else nil
	local pay = Eggs.pay(e.family, grade, fresh, riding)
	if e.gold then pay = math.floor(pay * 1.5) end
	-- Egg after egg without losing one: each pays a little more, and she flies a little faster.
	pay = math.floor(pay * (1 + 0.1 * math.min(6, r.streak or 0)))
	r.streak = (r.streak or 0) + 1
	local opened = {}
	for i = 2, 4 do opened[i] = Eggs.isOpen(i, r.data.roost) end
	r.data.roost[key] = (r.data.roost[key] or 0) + 1
	r.data.coins += pay
	r.data.runs += 1
	-- The first dragon climbs aboard by itself, and so does a better one than you had.
	if fresh and (r.data.riding == 0 or grade * 10 + e.family > ((r.data.riding - 1) % 4 + 1) * 10 + math.ceil(r.data.riding / 4)) then r.data.riding = tonumber(key) end
	mark(r)
	local news = nil
	for i = 2, 4 do if not opened[i] and Eggs.isOpen(i, r.data.roost) then news = i end end
	remote:FireClient(player, "hatched", { family = e.family, grade = grade, notches = e.notches, fresh = fresh, pay = pay, opens = news, count = r.data.roost[key] })
	tell(player, r)
	if e.owner and e.owner ~= player and riders[e.owner] then
		local o = riders[e.owner]
		local cut = math.floor(pay * Eggs.share)
		o.data.coins += cut
		mark(o)
		tell(e.owner, o)
		remote:FireClient(e.owner, "news", `{player.DisplayName} brought your egg home. Your share: {cut}`)
	end
	if grade == 4 then
		local f = Eggs.families[e.family]
		for other in riders do if other ~= player then remote:FireClient(other, "news", `{player.DisplayName} hatched a Legendary {f.baby}!`) end end
	end
end
function act.buy(player, r, id)
	for _, u in Eggs.upgrades do
		if u.id == id then
			local level = r.data.levels[id] or 0
			local price = u.prices[level + 1] or (u.loop and u.prices[1])
			if not price or r.data.coins < price then return end
			r.data.coins -= price
			r.data.levels[id] = if u.loop then (level + 1) % (#u.prices + 1) else level + 1
			mark(r)
			remote:FireClient(player, "bought", id, r.data.levels[id])
			tell(player, r)
			return
		end
	end
end
function act.ride(player, r, key)
	if type(key) ~= "number" or not r.data.roost[tostring(key)] then return end
	r.data.riding = key
	mark(r)
	tell(player, r)
end

function Heist.start(list, net)
	riders = list
	remote = Instance.new("RemoteEvent")
	remote.Name, remote.Parent = "Egg", net
	remote.OnServerEvent:Connect(function(player, what, ...)
		local r = riders[player]
		if not r or not r.ready or type(what) ~= "string" then return end
		-- Nobody needs more than this, and a flood is dropped.
		local now = os.clock()
		r.asks = math.min(12, (r.asks or 12) + (now - (r.asked or now)) * 8)
		r.asked = now
		if r.asks < 1 then return end
		r.asks -= 1
		if what == "hello" then
			tell(player, r)
			for _, e in loose do remote:FireClient(player, "loose", clean(e)) end
			return
		end
		if what == "steal" then r.stole = now end
		local f = act[what]
		if f then f(player, r, ...) end
	end)
	task.spawn(function()
		while true do
			task.wait(0.5)
			for _, e in loose do if os.clock() > e.ends or (e.owner and not riders[e.owner]) then gone(e, "home") end end
		end
	end)
end
--- Somebody left: their egg goes home.
function Heist.leave(player)
	for _, e in loose do if e.owner == player then gone(e, "home") end end
end
return Heist
