-- The three lines as timed runs: through a start gate, down to the finish arch. Coins count on the way.
local Runs = {}
Runs.__index = Runs
local GATES = { { id = "easy", x = -32 }, { id = "jumps", x = 0 }, { id = "sky", x = 32 } }
function Runs.new(data, world, remote)
	local self = setmetatable({ world = world, remote = remote, best = {}, names = {}, coins = 0, last = nil }, Runs)
	for _, l in data.lines do self.names[l.id] = l.name end
	return self
end
function Runs:reset()
	self.run = nil
	for _, c in self.world.coins do c.taken = nil end
end
function Runs:update(s)
	local z, was = s.z, self.last or s.z
	self.last = z
	-- Moved back to the start some other way: that run is over.
	if self.run and s.runTime < self.run.t then self.run = nil end
	if was > -42 and z <= -42 and z > -60 then
		for _, g in GATES do
			if math.abs(s.x - g.x) < 6.5 and s.y > 190 then
				self:reset()
				self.run = { id = g.id, t = s.runTime, coins = 0 }
				if self.onStart then self.onStart(g.id, self.names[g.id]) end
			end
		end
	end
	local r = self.run
	if r and was > -984 and z <= -984 and s.y < 30 then
		local took = s.runTime - r.t
		local best = self.best[r.id]
		if not best or took < best then self.best[r.id] = took end
		self.run = nil
		self.remote:FireServer("run", r.id, took)
		if self.onFinish then self.onFinish(r.id, self.names[r.id], took, best, r.coins) end
	end
	for _, c in self.world.coins do
		if c.there and not c.taken then
			local dx, dy, dz = s.x - c.x, s.y + 0.9 - c.y, s.z - c.z
			if dx * dx + dy * dy + dz * dz < 6.2 then
				c.taken = true
				self.coins += 1
				if r then r.coins += 1 end
				self.remote:FireServer("coin")
				if self.onCoin then self.onCoin(self.coins, c.at.Position) end
			end
		end
	end
end
function Runs:clock(s) return self.run and s.runTime - self.run.t end
return Runs
