-- What a player keeps: coins, dragons, upgrades. One key a player, named by their UserId.
-- If saving is not available (an unpublished place, an outage) the game plays on and says so.
local Players, Stores, RunService = game:GetService("Players"), game:GetService("DataStoreService"), game:GetService("RunService")
local Save = { live = {} }
local ok, store = pcall(function() return Stores:GetDataStore("Riders", "v1") end)
local FRESH = { coins = 0, roost = {}, levels = {}, riding = 0, runs = 0, best = {} }

local function copy(t)
	local o = {}
	for k, v in t do o[k] = if type(v) == "table" then copy(v) else v end
	return o
end
local function try(times, f)
	local good, value
	for i = 1, times do
		good, value = pcall(f)
		if good then break end
		if i < times then task.wait(i * 1.5) end
	end
	return good, value
end

--- The player's record. `saves` is false when nothing will be kept, and then nothing is ever written over.
function Save.load(player)
	local r = { data = copy(FRESH), saves = false, dirty = false }
	Save.live[player] = r
	if ok then
		local good, value = try(if RunService:IsStudio() then 1 else 4, function() return store:GetAsync("u_" .. player.UserId) end)
		if good then
			r.saves = true
			if type(value) == "table" then for k, v in value do if FRESH[k] ~= nil and type(v) == type(FRESH[k]) then r.data[k] = v end end end
		else warn("Playing without saving:", value) end
	end
	return r
end
function Save.write(player)
	local r = Save.live[player]
	if not r or not r.saves or not r.dirty then return end
	r.dirty = false
	local data = copy(r.data)
	local good, why = try(3, function() store:UpdateAsync("u_" .. player.UserId, function() return data, { player.UserId } end) end)
	if not good then r.dirty = true; warn("Could not save", why) end
end
function Save.close(player) Save.write(player); Save.live[player] = nil end
task.spawn(function()
	while true do
		task.wait(90)
		for player in Save.live do task.spawn(Save.write, player) end
	end
end)
game:BindToClose(function()
	local left = 0
	for player in Save.live do left += 1; task.spawn(function() Save.write(player); left -= 1 end) end
	local until_ = os.clock() + 20
	while left > 0 and os.clock() < until_ do task.wait(0.1) end
end)
return Save
