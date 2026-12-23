-- What a player keeps: coins, dragons, upgrades. One key a player, named by their UserId.
-- One server at a time may write a record. Somebody who leaves and joins again can arrive before the last server has
-- finished saving, so the record carries a lock: who has it, and when they last said so. A new server waits for it to be
-- let go, or to go quiet. If saving is not available (an unpublished place, an outage) the game plays on and says so.
local Stores, RunService = game:GetService("DataStoreService"), game:GetService("RunService")
local Save = { live = {} }
local ok, store = pcall(function() return Stores:GetDataStore("Riders", "v1") end)
local FRESH = { coins = 0, roost = {}, levels = {}, riding = 0, runs = 0, best = {} }
local Http = game:GetService("HttpService")
local EVERY, QUIET, ASK = 60, 150, 5 -- seconds between saves; without one before a lock is anybody's; between asking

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
	-- The lock belongs to this visit, not to this server: they may leave and come straight back to the same one.
	local r = { data = copy(FRESH), saves = false, dirty = false, id = Http:GenerateGUID(false) }
	Save.live[player] = r
	if not ok then return r end
	local began = os.clock()
	repeat
		local taken = false
		local good, value = try(if RunService:IsStudio() then 1 else 4, function()
			return store:UpdateAsync("u_" .. player.UserId, function(old)
				local lock = type(old) == "table" and old.lock
				taken = type(lock) == "table" and lock.by ~= r.id and os.time() - lock.at < QUIET
				if taken then return nil end
				local new = if type(old) == "table" then old else {}
				new.lock = { by = r.id, at = os.time() }
				return new, { player.UserId }
			end)
		end)
		if not good then warn("Playing without saving:", value) return r end
		if not taken then
			r.saves = true
			if type(value) == "table" then for k, v in value do if FRESH[k] ~= nil and type(v) == type(FRESH[k]) then r.data[k] = v end end end
			-- They may have gone while we waited. Let go of it again.
			if player.Parent == nil then Save.write(player, true, r) end
			return r
		end
		task.wait(ASK)
	until player.Parent == nil or os.clock() - began > QUIET + ASK * 2
	return r
end
--- Save what there is, and say the lock is still ours, or with `last` let it go. One write at a time for each player:
--- an old one that had to try again must never land on top of a newer one.
function Save.write(player, last, record)
	local r = record or Save.live[player]
	if not r or not r.saves then return end
	while r.writing do task.wait() end
	if not r.saves then return end
	r.writing, r.dirty = true, false
	local data, lost = copy(r.data), false
	if not last then data.lock = { by = r.id, at = os.time() } end
	local good, why = try(3, function()
		store:UpdateAsync("u_" .. player.UserId, function(old)
			local lock = type(old) == "table" and old.lock
			lost = type(lock) ~= "table" or lock.by ~= r.id
			if lost then return nil end
			return data, { player.UserId }
		end)
	end)
	if not good then r.dirty = true; warn("Could not save", why)
	elseif lost then r.saves = false; warn("Another visit has this record now") end
	r.writing = false
end
function Save.close(player)
	Save.write(player, true)
	Save.live[player] = nil
end
task.spawn(function()
	while true do
		task.wait(EVERY)
		for player in Save.live do task.spawn(Save.write, player) end
	end
end)
game:BindToClose(function()
	local left = 0
	for player in Save.live do left += 1; task.spawn(function() Save.close(player); left -= 1 end) end
	local until_ = os.clock() + 25
	while left > 0 and os.clock() < until_ do task.wait(0.1) end
end)
return Save
