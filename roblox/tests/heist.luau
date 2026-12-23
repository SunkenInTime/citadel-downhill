-- Two clients and one egg. One steals it and crashes; the other picks it up, brings it home, and the first gets a share.
local test = game:GetService("StudioTestService")
print("CitadelBench begin", version())
workspace:SetAttribute("Turn", 3) -- the same eggs in the nests every time: none of them the kind nobody can take
local result = Instance.new("RemoteEvent", game:GetService("ReplicatedStorage"))
result.Name = "BenchResult"
local server = Instance.new("Script")
server.Source = [==[
local test, Http = game:GetService("StudioTestService"), game:GetService("HttpService")
local result = game:GetService("ReplicatedStorage"):WaitForChild("BenchResult")
local thief, reports, loaded, stage = nil, {}, 0, {}
result.OnServerEvent:Connect(function(player, kind, data)
	if kind == "loaded" then
		thief = thief or player
		loaded += 1
		player:SetAttribute("Rich", "0 12 4")
		if loaded == 2 then task.wait(1); result:FireAllClients(thief) end
	elseif kind == "at" then stage[if player == thief then "thief" else "finder"] = data
	elseif kind == "error" then test:EndTest("error: " .. data)
	else
		reports[if player == thief then "thief" else "finder"] = data
		if reports.thief and reports.finder then
			for _, p in game:GetService("Players"):GetPlayers() do
				local r = reports[if p == thief then "thief" else "finder"]
				r.coins, r.dragons = p.leaderstats.Coins.Value, p.leaderstats.Dragons.Value
			end
			test:EndTest(Http:JSONEncode(reports))
		end
	end
end)
task.delay(100, function() test:EndTest("timeout, waiting for " .. Http:JSONEncode(stage)) end)
]==]
server.Parent = game:GetService("ServerScriptService")
local client = Instance.new("LocalScript")
client.Name = "Bench"
client.Source = [==[
local Players, RS = game:GetService("Players"), game:GetService("ReplicatedStorage")
local me, result = Players.LocalPlayer, RS:WaitForChild("BenchResult")
local thief
result.OnClientEvent:Connect(function(p) thief = p end)
local function trial()
	local limit = os.clock() + 85
	local function till(what, f) result:FireServer("at", what); while not f() do task.wait(); assert(os.clock() < limit, "never " .. what) end end
	till("loaded", function() return me:GetAttribute("LoadSeconds") and me.Character end)
	local net = RS.Park.Net.Egg
	local seen = {}
	net.OnClientEvent:Connect(function(what, a, b) seen[what] = { a = a, b = b, t = os.clock() } end)
	local function at(...) me:SetAttribute("Goto", ""); me:SetAttribute("Goto", string.format("%f %f %f %f %f", ...)) end
	result:FireServer("loaded")
	till("two of us", function() return thief ~= nil end)
	local function carried(p) return p.Character and p.Character:GetAttribute("Egg") end
	if me == thief then
		me:SetAttribute("Auto", "jumps")
		till("stole", function() return seen.egg and seen.egg.a end)
		local took = seen.egg.a
		task.wait(4)
		me:SetAttribute("Auto", "")
		me:SetAttribute("Crash", true)
		till("dropped", function() return seen.loose end)
		task.wait(0.5)
		at(-30, 9, -1000, 0, 6)
		till("a share", function() return seen.news end)
		return { family = took.family, news = seen.news.a, coinsThen = me.leaderstats.Coins.Value }
	end
	local loose
	till("saw it carried", function() return carried(thief) end)
	local eggs = 0
	till("an egg on the bike", function() eggs = 0; for _, m in workspace:GetChildren() do if m.Name == "Egg" and m:IsA("Model") and m:FindFirstChild("Warmth") then eggs += 1 end end return eggs == 1 end)
	-- A crash has to look like one from outside: thrown well clear of the bike.
	local bike, thrown = workspace[thief.Name .. "'s bike"].Hold, 0
	till("saw it dropped", function() return seen.loose end)
	loose = seen.loose.a
	local t = os.clock()
	while os.clock() - t < 1.5 do task.wait(); thrown = math.max(thrown, (thief.Character.HumanoidRootPart.Position - bike.Position).Magnitude) end
	till("free", function() return seen.free end)
	-- Right beside it and asking, while it is still its owner's: no.
	at(loose.at[1] + 6, loose.at[2] + 0.5, loose.at[3] + 6, 0, 0)
	task.wait(0.6)
	assert(workspace:GetServerTimeNow() < seen.free.b - 0.5, "Too late to ask early")
	net:FireServer("take", loose.id)
	task.wait(0.5)
	local early = carried(me)
	till("open to me", function() return workspace:GetServerTimeNow() > seen.free.b + 0.3 end)
	at(loose.at[1], loose.at[2] + 0.5, loose.at[3] + 2, 0, 2)
	till("picked up", function() return carried(me) end)
	local family = math.floor(carried(me) / 100)
	at(10, 14, -950, 0, 18)
	till("hatched", function() return seen.hatched end)
	task.wait(1)
	return { family = family, thrown = thrown, early = early or 0, pay = seen.hatched.a.pay, key = (seen.hatched.a.family - 1) * 4 + seen.hatched.a.grade }
end
local ok, data = xpcall(trial, debug.traceback)
result:FireServer(if ok then "done" else "error", data)
]==]
client.Parent = game:GetService("StarterPlayer").StarterPlayerScripts
task.wait(2)
local report = test:ExecuteMultiplayerTestAsync(2, {})
print("CitadelBench report", report)
assert(type(report) == "string" and string.sub(report, 1, 1) == "{", tostring(report))
local seen = game:GetService("HttpService"):JSONDecode(report)
assert(seen.thief.family == seen.finder.family and seen.finder.family > 1, "Not the same egg")
assert(seen.finder.early == 0, "It was taken while it was still its owner's")
assert(seen.finder.coins >= seen.finder.pay and seen.finder.dragons == 13, "The finder was not paid")
assert(seen.thief.coins >= math.floor(seen.finder.pay * 0.25), "No share for the one who stole it")
assert(seen.finder.thrown > 5, "Nobody else saw the crash: " .. seen.finder.thrown)
print("CitadelBench PASS")
