-- Delay drawing by two packets so tricks interpolate across ordinary
-- network jitter. Never extrapolate a player through a wall or a respawn.
local Text = game:GetService("TextService")
local Units = require(script.Parent.Units)
local Pose = require(game:GetService("ReplicatedStorage").Race.Pose)
local Rider = require(script.Parent.Rider)
local UI = require(script.Parent.UI)
local Rivals = {}
Rivals.__index = Rivals
local Shadow = require(script.Parent.Shadow)
local maxBikes = require(script.Parent.SunMask).slots - 1
local nameOffset = Vector3.new(0, 2.18 * Units.studs, 0)

function Rivals.new(parent)
	return setmetatable(
		{ parent = parent, streams = {}, pool = {}, candidates = {}, occupied = {}, nextBuild = 0 },
		Rivals
	)
end

local function makeBike(practice, index)
	local bike = Rider.new(nil, true)
	local name = Instance.new("BillboardGui")
	name.StudsOffsetWorldSpace = nameOffset
	name.Enabled = false
	-- A chunk's centre is offset from the bike. Anchor the label at
	-- the animated root so riders on banks keep their names overhead.
	local anchor = Instance.new("Attachment")
	anchor.Name = "Nameplate"
	anchor.Parent = bike.parts[1]
	name.Adornee = anchor
	name.MaxDistance = 58 * Units.studs
	name.LightInfluence = 0
	name.Parent = bike.model
	local ribbon = UI.frame(name, 2, 1, 128, 22, UI.navy, 0.2, 11)
	ribbon.Size = UDim2.new(1, -4, 1, -2)
	local label = UI.label(ribbon, "", 6, 0, 116, 22, 13, UI.ivory, true)
	label.Size = UDim2.new(1, -12, 1, 0)
	label.TextTruncate = Enum.TextTruncate.AtEnd
	local shadow = Shadow.new(bike.model, practice, index)
	return { bike = bike, label = label, tag = name, anchor = anchor, shadow = shadow }
end

function Rivals:build(practice)
	-- Mesh creation yields. Keep it outside the render step, once per
	-- simultaneous rider, and reuse rigs across retries and course changes.
	if self.building or os.clock() < self.nextBuild or #self.pool >= maxBikes then return end
	self.building = true
	task.defer(function()
		local ok, slot = pcall(makeBike, practice, #self.pool + 1)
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
function Rivals:draw(s, elapsed, now, course, practice)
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
					local display = r.player.DisplayName
					slot.label.Text = display
					slot.width =
						math.clamp(Text:GetTextSize(display, 13, UI.heavy, Vector2.new(800, 24)).X + 26, 68, 164)
					slot.tag.Size = UDim2.fromOffset(slot.width, 24)
					slot.bike.model.Name = r.player.Name
					break
				end
			end
		end
		if not r.slot then
			self:build(practice)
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
		local dt, reset = math.min(0.1, r.delta), not bike.model.Parent
		bike:shade(Shadow.occlusion(course.hf, pose), dt, reset)
		bike:update(pose, dt, reset)
		r.slot.shadow:visitor(course, practice, bike, pose, gap, now, reset)
		r.slot.anchor.WorldPosition = bike.root.Position * Units.studs
		if not bike.model.Parent then bike.model.Parent = self.parent end
		r.delta = 0
	end
end

-- Leave room for the rider in front of the camera and for controls
-- that move with the viewport. Place names nearest first. A tag can
-- step to either side of its bike, but never in front of a world wall.
local function fits(rects, x, y, half, size)
	if x < half or x + half > size.X or y < 24 or y > size.Y then return false end
	for _, box in rects do
		if x + half > box.Min.X and x - half < box.Max.X and y > box.Min.Y and y - 24 < box.Max.Y then
			return false
		end
	end
	return true
end

function Rivals:labels(camera, s, hud)
	if #self.candidates == 0 then return end
	local occupied = self.occupied
	table.clear(occupied)
	local size = camera.ViewportSize
	if hud then
		local here = Vector3.new(s.x, s.y, s.z) * Units.studs
		local top = camera:WorldToViewportPoint(here + nameOffset)
		local foot = camera:WorldToViewportPoint(here)
		local radius = math.max(22, math.abs(foot.Y - top.Y) * 0.47)
		table.insert(occupied, Rect.new(top.X - radius, top.Y - 4, top.X + radius, foot.Y + 10))
		-- AbsolutePosition includes the top-bar inset even though the HUD
		-- fills the screen. Express both rectangles in viewport pixels.
		local origin = hud.root.AbsolutePosition
		for _, object in hud.root:GetChildren() do
			if object:IsA("GuiObject") and object.Visible and object.AbsoluteSize.X < size.X - 2 then
				local a = object.AbsolutePosition - origin
				local pad = Vector2.new(4, 6)
				table.insert(occupied, Rect.new(a - pad, a + object.AbsoluteSize + pad))
			end
		end
	end
	for i = 1, math.min(#self.candidates, maxBikes) do
		local slot = self.candidates[i].slot
		if not slot or not slot.bike.model.Parent then continue end
		local tag = slot.tag
		local p, inside = camera:WorldToViewportPoint(slot.anchor.WorldPosition + nameOffset)
		local visible = false
		if hud and inside and p.Z < tag.MaxDistance then
			local half, y = slot.width / 2 + 4, p.Y
			for _, side in { 0, 1, -1 } do
				local dx = side * (half + 18)
				local x = p.X + dx
				if fits(occupied, x, y, half, size) then
					tag.SizeOffset = Vector2.new(dx / slot.width, 0.5)
					table.insert(occupied, Rect.new(x - half, y - 28, x + half, y + 4))
					visible = true
					break
				end
			end
		end
		tag.Enabled = visible
	end
end

return Rivals
