--!native
--!optimize 2
-- Pipeline.streak evaluated on the deforming meadow lattice. The second
-- camera in Renderer.ts follows the bike's velocity. Its rotation stays
-- fixed, so turning to look back never generates a false streak.
local blur = require(game:GetService("ReplicatedStorage").Engine.config.giLook).MOTION_BLUR
local Shutter = {}
Shutter.__index = Shutter

local inner, spread = blur.riderInner, 1 / (blur.riderOuter - blur.riderInner)
local near, depth = blur.riderDepthInner, 1 / (blur.riderDepthOuter - blur.riderDepthInner)
local function smooth(x)
	local k = math.clamp(x, 0, 1)
	return k * k * (3 - 2 * k)
end

function Shutter.new() return setmetatable({}, Shutter) end

function Shutter:frame(view, rider, fov)
	local velocity = vector.create(rider.vx, rider.vy, rider.vz)
	local open = blur.enabled * smooth((vector.magnitude(velocity) - blur.speedLo) / (blur.speedHi - blur.speedLo))
	self.open = open
	if open == 0 then
		return 0
	end
	local sight = view.LookVector
	local target = vector.create(rider.x, rider.y + 0.9, rider.z) - view.Position
	local distance = math.max(1, vector.magnitude(target))
	self.target = target * (distance / math.max(0.01, vector.dot(target, sight)))
	self.distance = distance
	self.sight = sight
	self.velocity = velocity
	self.approach = vector.dot(velocity, sight)
	self.limit = 2 * math.tan(math.rad(fov) * 0.5) * blur.maxFrac
	self.duration = open * blur.shutter
	return open
end

-- Returns the full shutter displacement in metres at this root's depth.
-- Work on the image plane so both edges stay above sloping ground. The
-- projected length after the soft limit matches the web frame-height cap.
function Shutter:stroke(ray: vector)
	local range = vector.dot(ray, self.sight)
	if range <= 0.1 then
		return vector.zero, 0
	end
	local onPlane = ray / range
	local separation = math.abs(vector.magnitude(ray) - self.distance)
	local keep = 1
	if separation < blur.riderDepthOuter then
		local dr = vector.magnitude(onPlane * self.distance - self.target)
		keep = math.max(smooth((dr - inner) * spread), smooth((separation - near) * depth))
	end
	local shift = self.velocity - onPlane * self.approach
	local scale = self.duration * keep * range / math.max(0.1, range + self.approach * blur.sourceShutter)
	local cap = self.limit * range
	return shift * (scale * cap / (cap + vector.magnitude(shift) * scale)), keep
end

return Shutter
