-- The server seats every avatar on a bike and passes poses along. Each rider's own
-- machine runs their bike, so riding feels instant whatever their ping.
local Players = game:GetService("Players")
local RS = game:GetService("ReplicatedStorage")
local Park = RS:WaitForChild("Park")
local Units, Pose = require(Park.Units), require(Park.Pose)
local S = Units.studs
local START = Vector3.new(0, 201, 0) * S

local spawnAt = Instance.new("SpawnLocation")
spawnAt.Anchored, spawnAt.CanCollide, spawnAt.Transparency = true, false, 1
spawnAt.Size, spawnAt.CFrame, spawnAt.Duration = Vector3.new(12, 1, 12), CFrame.new(START), 0
spawnAt.Parent = workspace

local net = Instance.new("Folder")
net.Name = "Net"
local stream = Instance.new("UnreliableRemoteEvent")
stream.Name, stream.Parent = "Pose", net
local chain = Instance.new("RemoteEvent")
chain.Name, chain.Parent = "Chain", net
local score = Instance.new("RemoteEvent")
score.Name, score.Parent = "Score", net
net.Parent = Park

local riders = {}
local function seat(player, character)
	local humanoid = character:WaitForChild("Humanoid", 10)
	local root = character:WaitForChild("HumanoidRootPart", 10)
	if not humanoid or not root then return end
	local animate = character:FindFirstChild("Animate")
	if animate then animate:Destroy() end
	humanoid.BreakJointsOnDeath = false
	humanoid.AutoRotate = false
	humanoid.DisplayDistanceType = Enum.HumanoidDisplayDistanceType.None
	root.Anchored = true
	character:SetAttribute("Chain", 0)
end
local function join(player)
	if riders[player] then return end
	riders[player] = { packets = 4, last = os.clock(), sent = 0, chain = 0, coin = 0 }
	local stats = Instance.new("Folder")
	stats.Name = "leaderstats"
	for _, name in { "Best Chain", "Coins" } do
		local v = Instance.new("IntValue")
		v.Name, v.Parent = name, stats
	end
	stats.Parent = player
	player.CharacterAdded:Connect(function(c) seat(player, c) end)
	if player.Character then seat(player, player.Character) end
end
Players.PlayerAdded:Connect(join)
for _, p in Players:GetPlayers() do join(p) end
Players.PlayerRemoving:Connect(function(p) riders[p] = nil end)

stream.OnServerEvent:Connect(function(player, packet)
	local r = riders[player]
	if not r or not Pose.valid(packet) then return end
	local now = os.clock()
	r.packets = math.min(4, r.packets + (now - r.last) * 24)
	r.last = now
	if r.packets < 1 then return end
	r.packets -= 1
	for other in riders do
		if other ~= player then stream:FireClient(other, player, workspace:GetServerTimeNow(), packet) end
	end
end)

-- Worn by the avatar, because a Player's own attributes never reached the other riders in testing.
local function show(player, r)
	if player.Character then player.Character:SetAttribute("Chain", r.chain) end
end

-- A chain grows one link at a time and no faster than anybody could do it.
chain.OnServerEvent:Connect(function(player, action, value)
	local r = riders[player]
	if not r then return end
	local now = os.clock()
	if action == "link" then
		if now - r.sent < 0.12 then return end
		r.sent = now
		r.chain += 1
		show(player, r)
	elseif action == "end" then
		local n = r.chain
		r.chain = 0
		show(player, r)
		if n < 2 or value ~= true then return end
		local stats = player.leaderstats
		stats["Best Chain"].Value = math.max(stats["Best Chain"].Value, n)
		stats.Coins.Value += n * n
	end
end)

-- Coins and times. The bike runs on the rider's machine, so these are only as honest as it is: fine
-- for a scoreboard, and to be checked here before anything can be bought with them.
score.OnServerEvent:Connect(function(player, kind, id, took)
	local r = riders[player]
	if not r then return end
	if kind == "coin" then
		local now = os.clock()
		if now - r.coin < 0.03 then return end
		r.coin = now
		player.leaderstats.Coins.Value += 1
	elseif kind == "run" and (id == "easy" or id == "jumps" or id == "sky") and type(took) == "number" and took > 15 and took < 3600 then
		local best = player:GetAttribute("Best_" .. id)
		if not best or took < best then player:SetAttribute("Best_" .. id, took) end
	end
end)
