-- Every number of the egg game, shared by both sides. DESIGN.md says why.
local Eggs = {}
local rgb = Color3.fromRGB

--- Four families. `open` is what a player must have to steal one: how many eggs brought home, and the best grade.
--- `speed` is how fast the mother flies at the summit and `top` at the harbour. `behind` is the most
--- metres you can put between you and her: a Royal's mother is always just behind. `need` is the warmth that fills all
--- twelve lights: a rarer egg takes more of it. `fires` is how many strips of fire she lays at once.
Eggs.families = {
	{ id = 1, name = "Moss", baby = "Pup", shell = rgb(118, 196, 96), mark = rgb(236, 240, 190), pattern = "A", glow = rgb(190, 255, 120), speed = 12, top = 16, behind = 70, need = 16, fires = 0, pays = 30, open = { dragons = 0, grade = 1 } },
	{ id = 2, name = "Ember", baby = "Frill", shell = rgb(224, 92, 58), mark = rgb(255, 200, 90), pattern = "C", glow = rgb(255, 170, 70), speed = 15, top = 22, behind = 56, need = 20, fires = 1, pays = 75, open = { dragons = 2, grade = 1 } },
	{ id = 3, name = "Frost", baby = "Spike", shell = rgb(92, 150, 232), mark = rgb(226, 246, 255), pattern = "B", glow = rgb(150, 225, 255), speed = 18, top = 27, behind = 44, need = 25, fires = 2, pays = 180, open = { dragons = 6, grade = 3 } },
	{ id = 4, name = "Royal", baby = "Moth", shell = rgb(146, 84, 214), mark = rgb(255, 208, 84), pattern = "D", glow = rgb(255, 150, 250), speed = 20, top = 31, behind = 34, need = 30, fires = 3, pays = 450, open = { dragons = 12, grade = 4 } },
}
--- Four grades. `from` is the notch where each begins.
Eggs.grades = {
	{ id = 1, name = "Common", from = 0, times = 1, bonus = 0.05, scale = 0.8, color = rgb(226, 230, 238) },
	{ id = 2, name = "Rare", from = 3, times = 2, bonus = 0.1, scale = 0.92, color = rgb(92, 190, 255) },
	{ id = 3, name = "Epic", from = 7, times = 4, bonus = 0.2, scale = 1.04, color = rgb(196, 120, 255) },
	{ id = 4, name = "Legendary", from = 11, times = 8, bonus = 0.35, scale = 1.18, color = rgb(255, 200, 60) },
}
Eggs.notches = 12 -- lights on the rack
--- One point of warmth, in lights.
function Eggs.heat(family) return Eggs.notches / Eggs.families[family].need end
Eggs.step = 30 -- metres further down before the next trick counts
Eggs.gold = 2 -- notches a golden nest's egg starts with
Eggs.craving = 2 -- extra notches for the trick the egg asked for
Eggs.crash = 3 -- notches a crash costs, before straps
Eggs.keep = 4 -- seconds a dropped egg is its owner's alone, once they are riding again
Eggs.clip = 2 -- lights lost when she clips the bike on her way past
Eggs.wait = 14 -- seconds after that before the mother takes a loose egg home
Eggs.share = 0.25 -- of the pay, to the one who dropped it
Eggs.clutch = 180 -- seconds between the mother moving her eggs
--- The three nests, in island metres, each just before a gate and to the right of its path. `line` is what it leads to.
Eggs.nests = { { x = -25.5, z = -31, line = "easy" }, { x = 6.5, z = -31, line = "jumps" }, { x = 38.5, z = -31, line = "sky" } }
Eggs.reach = 7 -- metres from the nest's middle an arm can get an egg
Eggs.home = -984 -- past the finish arch (z), an egg is home
Eggs.least = 18 -- seconds no honest ride from summit to harbour can beat

--- The gap between the mother and the rider, in metres.
Eggs.lead = { start = 45, quiet = 20, shadow = 30, close = 15, snatch = 2, shake = 22 }

--- What a trick is worth the first time. Again, and it is worth 1.
Eggs.warmth = {
	Barspin = 2, Tailwhip = 2, Tabletop = 2, ["X-up"] = 2, Banner = 1, ["180"] = 2, ["360"] = 3, ["540"] = 4, ["720"] = 5, ["900"] = 5, ["1080"] = 5,
	Backflip = 3, Frontflip = 3, ["Double Backflip"] = 5, ["Double Frontflip"] = 5,
	Grind = 2, Drift = 1, ["Rail slide"] = 1, Manual = 1, ["Big air"] = 1, Bounce = 1, ["Fire hop"] = 2, Ducked = 2,
}
--- What an egg may ask for, easy ones first. `from` is how many dragons before it starts asking.
Eggs.cravings = {
	{ trick = "Manual", say = "Wheelie!", keys = "On the ground: hold click", touch = "On the ground: hold TRICK", from = 0 },
	{ trick = "Drift", say = "Drift!", keys = "S + A or D, then let go", touch = "Pull down and to a side, let go", from = 0 },
	{ trick = "Barspin", say = "Barspin!", keys = "In the air: A or D + click", touch = "In the air: stick to a side + TRICK", from = 0 },
	{ trick = "180", say = "Spin 180!", keys = "In the air: right click + A or D", touch = "In the air: FLIP + stick to a side", from = 0 },
	{ trick = "Tailwhip", say = "Tailwhip!", keys = "In the air: W + click", touch = "In the air: stick up + TRICK", from = 0 },
	{ trick = "Backflip", say = "Backflip!", keys = "Big jump: right click + S", touch = "Big jump: FLIP + stick down", from = 1 },
	{ trick = "Grind", say = "Grind something!", keys = "Hop onto a rail", touch = "Hop onto a rail", from = 1 },
	{ trick = "360", say = "Spin 360!", keys = "Hold right click + A or D", touch = "Hold FLIP + stick to a side", from = 1 },
	{ trick = "Tabletop", say = "Tabletop!", keys = "In the air: S + click, hold", touch = "In the air: stick down + hold TRICK", from = 2 },
	{ trick = "Frontflip", say = "Frontflip!", keys = "Big jump: right click + W", touch = "Big jump: FLIP + stick up", from = 3 },
	{ trick = "540", say = "Spin 540!", keys = "Hold right click + A or D", touch = "Hold FLIP + stick to a side", from = 6 },
}
--- Bought at the harbour. `by` is the gain a level.
Eggs.upgrades = {
	{ id = "straps", name = "Straps", say = "Crashes cost less warmth", prices = { 150, 1500 } },
	{ id = "blanket", name = "Blanket", say = "Eggs start warmer", prices = { 200, 1200, 6000 } },
	{ id = "tyres", name = "Soft tyres", say = "She wakes up later", prices = { 100, 400, 1800, 7000 } },
	{ id = "arms", name = "Long arms", say = "Dropped eggs jump to you", prices = { 80, 300, 1200, 5000 } },
	{ id = "paint", name = "Bike paint", say = "A new colour", prices = { 60, 60, 60, 60, 60, 60, 60, 60 }, loop = true },
	{ id = "trail", name = "Trail", say = "A new trail", prices = { 120, 120, 120, 120, 120, 120 }, loop = true },
}

--- What banking a chain of n pays. Both sides ask here, so what is shown is what arrives.
function Eggs.chain(n) return math.min(60, n * n) end
function Eggs.gradeAt(notches)
	local g = 1
	for i, x in Eggs.grades do if notches >= x.from then g = i end end
	return g
end
--- A dragon's name in the roost: family and grade as one number, 1 to 16.
function Eggs.key(family, grade) return (family - 1) * 4 + grade end
--- Eggs brought home, and the best grade among them.
function Eggs.count(roost)
	local n, best = 0, 0
	for k, many in roost do n += many; best = math.max(best, (tonumber(k) - 1) % 4 + 1) end
	return n, best
end
function Eggs.isOpen(family, roost)
	local n, best = Eggs.count(roost)
	local need = Eggs.families[family].open
	return n >= need.dragons and (need.dragons == 0 or best >= need.grade)
end
--- Which family each of the three nests holds in this stretch of time, and which nest is golden. The same for
--- everybody. Somebody who has not opened a family yet finds the best one they have in its place.
function Eggs.clutchAt(now)
	-- (Set Turn on the workspace in Studio to hold one arrangement still.)
	local turn = workspace:GetAttribute("Turn") or math.floor(now / Eggs.clutch)
	local order = { { 1, 2, 3 }, { 2, 4, 1 }, { 3, 1, 4 }, { 4, 3, 2 }, { 1, 3, 2 }, { 2, 1, 4 }, { 4, 2, 1 }, { 3, 4, 2 } }
	return order[turn % #order + 1], (turn * 7) % 3 + 1, turn
end
function Eggs.offer(family, roost)
	while family > 1 and not Eggs.isOpen(family, roost) do family -= 1 end
	return family
end
function Eggs.pay(family, grade, fresh, riding)
	local pay = Eggs.families[family].pays * Eggs.grades[grade].times * (if fresh then 2 else 1)
	return math.floor(pay * (1 + (if riding then Eggs.grades[riding].bonus else 0)) + 0.5)
end
return Eggs
