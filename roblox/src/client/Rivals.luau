-- Delay drawing by two packets so tricks interpolate across ordinary
-- network jitter. Never extrapolate a player through a wall or a respawn.
local Units = require(script.Parent.Units)
local Pose = require(game:GetService("ReplicatedStorage").Race.Pose)
local Rider = require(script.Parent.Rider)
local UI = require(script.Parent.UI)
local Rivals = {}
Rivals.__index = Rivals
local maxBikes = 5

function Rivals.new(parent)
	return setmetatable({ parent = parent, streams = {}, pool = {}, candidates = {}, nextBuild = 0 }, Rivals)
end

local function makeBike()
	local bike = Rider.new(nil, true)
	local name = Instance.new("BillboardGui")
	name.Size = UDim2.fromOffset(132, 24)
	name.StudsOffsetWorldSpace = Vector3.new(0, 2.35 * Units.studs, 0)
	-- The skin moves in bone space. Its MeshPart stays at the origin,
	-- so its centre is not a useful anchor for a player's name.
	local anchor = Instance.new("Attachment")
	anchor.Name = "Nameplate"
	anchor.Parent = bike.parts[1]
	name.Adornee = anchor
	name.MaxDistance = 58 * Units.studs
	name.LightInfluence = 0
	name.Parent = bike.model
	local ribbon = UI.frame(name, 2, 1, 128, 22, UI.navy, 0.2, 11)
	local label = UI.label(ribbon, "", 6, 0, 116, 22, 13, UI.ivory, true)
	label.TextTruncate = Enum.TextTruncate.AtEnd
	return { bike = bike, label = label, anchor = anchor }
end

function Rivals:build()
	-- Mesh creation yields. Keep it outside the render step, once per
	-- simultaneous rider, and reuse rigs across retries and course changes.
	if self.building or os.clock() < self.nextBuild or #self.pool >= maxBikes then return end
	self.building = true
	task.defer(function()
		local ok, slot = pcall(makeBike)
		self.building = false
		if ok then
			table.insert(self.pool, slot)
		else
			warn("[Citadel] Could not allocate another rider: " .. tostring(slot))
			self.nextBuild = os.clock() + 5
		end
	end)
end

function Rivals:clear()
	table.clear(self.streams)
	table.clear(self.candidates)
	for _, slot in self.pool do
		slot.bike.model.Parent = nil
		slot.current = nil
	end
end

function Rivals:receive(player, stamp, packet)
	if not player then return end
	local r = self.streams[player]
	if r and stamp <= r.stamp then return end
	local pos = Pose.location(packet)
	local sample = Pose.unpack(packet)
	if not r or stamp - r.stamp > 0.5 or (pos - r.pos).Magnitude > 18 then
		r = { player = player, queue = {}, draw = table.clone(sample) }
		self.streams[player] = r
	end
	r.pos, r.stamp = pos, stamp
	if #r.queue >= 7 then table.remove(r.queue, 1) end
	table.insert(r.queue, { s = sample, t = stamp })
end

local function closer(a, b) return a.distance < b.distance end
function Rivals:draw(s, elapsed, now)
	local here = Vector3.new(s.x, s.y, s.z)
	local list = self.candidates
	table.clear(list)
	for player, r in self.streams do
		if now - r.stamp > 1 or not player.Parent then
			self.streams[player] = nil
			continue
		end
		r.distance = (r.pos - here).Magnitude
		r.visible = false
		if r.distance < Pose.range then table.insert(list, r) end
	end
	table.sort(list, closer)
	for i = 1, math.min(#list, maxBikes) do
		list[i].visible = true
	end
	for _, slot in self.pool do
		local r = slot.current
		if r and (self.streams[r.player] ~= r or not r.visible) then
			slot.bike.model.Parent = nil
			slot.current, r.slot = nil, nil
		end
	end
	local at = now - 2 * Pose.interval
	for i = 1, math.min(#list, maxBikes) do
		local r = list[i]
		if not r.slot then
			for _, slot in self.pool do
				if not slot.current then
					r.slot, slot.current = slot, r
					slot.label.Text = r.player.DisplayName
					slot.bike.model.Name = r.player.Name
					break
				end
			end
		end
		if not r.slot then
			self:build()
			continue
		end
		local q = r.queue
		while #q > 1 and q[2].t <= at do
			table.remove(q, 1)
		end
		local a, b = q[1], q[2]
		local pose = if b then Pose.blend(a.s, b.s, (at - a.t) / (b.t - a.t), r.draw) else a.s
		local bike = r.slot.bike
		-- At the exact same start line two identical bikes would z-fight.
		local gap = (here - Vector3.new(pose.x, pose.y, pose.z)).Magnitude
		if gap < 0.78 then
			bike.model.Parent = nil
			continue
		end
		r.delta = (r.delta or 0) + elapsed
		if gap > 42 and r.delta < 1 / 22 and bike.model.Parent then continue end
		bike:update(pose, math.min(0.1, r.delta), not bike.model.Parent)
		r.slot.anchor.WorldPosition = bike.root.Position * Units.studs
		if not bike.model.Parent then bike.model.Parent = self.parent end
		r.delta = 0
	end
end

return Rivals
