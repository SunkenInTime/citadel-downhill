-- The chain: everything you link together before you either crash or roll about doing nothing.
-- It only runs down while the tyres are on something flat, so the air is always safe.
local Chain = {}
Chain.__index = Chain
local HOLD = 2.6
local names = { bounce = "Bounce", latch = "Grind", driftBoost = "Drift", railSnap = "Slide", railTransfer = "Transfer", slam = "Slam" }

function Chain.new(remote)
	return setmetatable({ n = 0, left = 0, remote = remote, tricks = {} }, Chain)
end
function Chain:link(text)
	self.n += 1
	self.left = HOLD
	self.remote:FireServer("link")
	if self.onLink then self.onLink(self.n, text) end
end
function Chain:event(e, s)
	if e.type == "trick" then self:link(e.name)
	elseif e.type == "bail" then self:finish(false)
	elseif e.type == "land" and s.airT > 1.3 and e.grade ~= "slam" and e.grade ~= "sketchy" then self:link("Big air")
	elseif names[e.type] then self:link(names[e.type]) end
end
function Chain:finish(landed)
	if self.n > 0 then
		self.remote:FireServer("end", landed)
		if self.onEnd then self.onEnd(self.n, landed) end
	end
	self.n, self.left = 0, 0
end
function Chain:update(dt, mode)
	if self.n == 0 or mode == "air" or mode == "grind" then return end
	self.left -= dt
	if self.left <= 0 then self:finish(true) end
end
Chain.hold = HOLD
return Chain
