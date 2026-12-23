-- Two clients on Crown Island. One rides Cloud Line while the other watches.
local test = game:GetService("StudioTestService")
print("CitadelBench begin", version())
local result = Instance.new("RemoteEvent", game:GetService("ReplicatedStorage"))
result.Name = "BenchResult"
local server = Instance.new("Script")
server.Source = [==[
local test = game:GetService("StudioTestService")
local Http = game:GetService("HttpService")
local result = game:GetService("ReplicatedStorage"):WaitForChild("BenchResult")
local rider, reports, loaded = nil, {}, 0
result.OnServerEvent:Connect(function(player, kind, data)
	if kind == "loaded" then
		rider = rider or player
		loaded += 1
		-- Both clients work to one start time. Either can take half a minute to load.
		if loaded == 2 then result:FireAllClients(rider, workspace:GetServerTimeNow() + 2) end
	elseif kind == "error" then test:EndTest("error: " .. data)
	else
		reports[if player == rider then "rider" else "watcher"] = data
		if reports.rider and reports.watcher then
			reports.best, reports.coins = rider.leaderstats["Best Chain"].Value, rider.leaderstats.Coins.Value
			test:EndTest(Http:JSONEncode(reports))
		end
	end
end)
task.delay(95, function() test:EndTest("timeout") end)
]==]
server.Parent = game:GetService("ServerScriptService")
local client = Instance.new("LocalScript")
client.Name = "Bench"
client.Source = [==[
local Players = game:GetService("Players")
local me = Players.LocalPlayer
local result = game:GetService("ReplicatedStorage"):WaitForChild("BenchResult")
local rider, start
result.OnClientEvent:Connect(function(p, at) rider, start = p, at end)
local function trial()
	local limit = os.clock() + 80
	while not (workspace:FindFirstChild(me.Name .. "'s bike") and me.Character) do task.wait(); assert(os.clock() < limit, "never got a bike") end
	result:FireServer("loaded")
	while #Players:GetPlayers() < 2 or not rider do task.wait(); assert(os.clock() < limit, "alone") end
	while workspace:GetServerTimeNow() < start do task.wait() end
	if me == rider then
		me:SetAttribute("Auto", "sky")
		local root = me.Character.HumanoidRootPart
		while root.Position.Z / 3.2 > -60 do task.wait(); assert(os.clock() < limit, "never left") end
		local peak, t, log, was = 0, os.clock(), {}, nil
		while os.clock() - t < 10 do
			task.wait()
			local n = (me.Character:GetAttribute("Chain") or 0)
			peak = math.max(peak, n)
			local p = me.Character.HumanoidRootPart.Position / 3.2
			if n ~= was then was = n; table.insert(log, string.format("x%d %.1fs z%.0f y%.0f", n, os.clock() - t, p.Z, p.Y)) end
		end
		return { peak = peak, log = table.concat(log, " | ") }
	end
	local bike = workspace:WaitForChild(rider.Name .. "'s bike", 10)
	assert(bike, "The other rider has no bike here")
	local hold, char = bike.Hold, rider.Character
	local label
	local far, seat, chain, moves, high, last = 0, 0, 0, 0, 0, nil
	local first = hold.Position
	-- A busy machine can take a while to get the first pose across. Time the ride from when it shows.
	while (hold.Position - first).Magnitude < 1 do task.wait(); assert(os.clock() < limit, "The other rider never moved") end
	first = hold.Position
	local t = os.clock()
	while os.clock() - t < 13 do
		task.wait()
		local p = hold.Position
		if last and (p - last).Magnitude > 0.05 then
			moves += 1
			-- The avatar has to stay on the bike it is riding.
			seat = math.max(seat, (char.HumanoidRootPart.Position - p).Magnitude)
		end
		far, high, last = math.max(far, (p - first).Magnitude), math.max(high, p.Y), p
		local n = rider.Character:GetAttribute("Chain") or 0
		if n > chain then chain, label = n, bike:FindFirstChildWhichIsA("BillboardGui").TextLabel.Text end
	end
	assert(far > 100 and moves > 20, "Did not see the other rider move: " .. far .. " " .. moves)
	assert(seat < 9, "The avatar came off the bike: " .. seat)
	return { far = math.floor(far), moves = moves, seat = seat, chain = chain, label = label }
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
assert(seen.watcher.chain == seen.rider.peak and seen.rider.peak > 1, "The two players saw different chains")
print("CitadelBench PASS")
