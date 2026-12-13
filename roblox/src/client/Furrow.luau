-- The shutter leaves the wheel, the parted stems touching it and their
-- immediate surroundings sharp. Keep four small, world-aligned pieces of
-- the meadow under that area. Each disappears below the canopy a full
-- two metres before we reuse its bones on the other side of the rider.
local palette = require(game.ReplicatedStorage.Engine.config.look).MEADOW
local Furrow = {}
Furrow.__index = Furrow
local Field = require(script.Parent.Field)
local Blades = require(script.Parent.Blades)
local Units = require(script.Parent.Units)
local scale = Units.studs
local shutter = require(game:GetService("ReplicatedStorage").Engine.config.giLook).MOTION_BLUR

function Furrow.new(parent)
	local group = {}
	local template = Blades.template("furrow", 1)
	for i = 1, 4 do
		local part = template:Clone()
		part.CFrame = CFrame.new(0, -180 * scale, 0)
		part.Transparency = 0.16
		part.Parent = parent
		local bones = table.create(81)
		for k = 1, 81 do
			bones[k] = part["Root" .. (k - 1)]
		end
		group[i] = {
			part = part,
			bones = bones,
			height = table.create(81),
			raised = table.create(81),
			x = math.huge,
			z = math.huge,
		}
	end
	return setmetatable({ pieces = group, visible = false }, Furrow)
end

local function move(patch, x, z, hf)
	patch.x, patch.z = x, z
	for i = 1, 81 do
		local bx, bz = x + ((i - 1) % 9 - 4) * 0.5, z + ((i - 1) // 9 - 4) * 0.5
		local height = Field.height(hf, hf.h.data, bx, bz)
		local density = Field.map(hf, hf.map.data, bx, bz, 0)
		patch.height[i] = (height + 180 - (1 - density) * 0.55) * scale
	end
end

function Furrow:update(meadow, s, t, open)
	local hf = meadow.course.hf
	local height = s.y - Field.height(hf, hf.h.data, s.x, s.z)
	local strength = math.min(1, open * 3) * math.clamp(1.05 - height * 0.72, 0, 1)
	if strength <= 0.01 then
		-- Even one skinned part crossing full transparency rebuilds the
		-- entire meadow cluster. Park hidden roots, keeping the skin bound.
		if self.visible then
			for _, piece in self.pieces do
				for _, bone in piece.bones do
					bone.Transform = CFrame.identity
				end
				piece.x = math.huge
			end
			self.visible = false
		end
		return
	end
	self.visible = true

	local tyre = meadow.tyre
	local yaw = s.heading - s.driftAngle
	local sn, cs = math.sin(yaw), math.cos(yaw)
	local focus = 0.42 + 0.49 * open
	local x, z = math.round((s.x - sn * focus) / 4), math.round((s.z - cs * focus) / 4)
	local reach = palette.trailShoulder * (0.55 + 0.45 * math.min(1, tyre.power))
	local wake = math.min(1, tyre.power * 1.6)
	local travel = (tyre.x - s.x) * sn + (tyre.z - s.z) * cs
	local shift = (tyre.x - s.x) * cs - (tyre.z - s.z) * sn
	local back = Vector3.new(sn, 0, cs)
	local wind = math.sin(2.6 * t) * 0.12
	for i, patch in self.pieces do
		local px = 4 * x + if (x + i) % 2 == 1 then -2 else 2
		local pz = 4 * z + if (z + (i - 1) // 2) % 2 == 0 then -2 else 2
		local shifted = patch.x ~= px or patch.z ~= pz
		if shifted then move(patch, px, pz, hf) end
		local tile = meadow.active.near[px * 1048576 + pz]
		if tile and patch.tint ~= tile.tint then
			patch.tint = tile.tint
			patch.part.Color = Color3.new(tile.tint.R * 0.9, tile.tint.G * 0.96, tile.tint.B * 0.89)
		end

		local ax, az = px * scale, pz * scale
		for j, bone in patch.bones do
			local dx = px + ((j - 1) % 9 - 4) * 0.5 - s.x
			local dz = pz + ((j - 1) // 9 - 4) * 0.5 - s.z
			-- Leave roots outside the clear area parked below the soil.
			-- The web shutter keeps detail at the plane of the rider.
			-- The ground closer to the lens blurs again behind the tyre.
			local frontX, frontZ = dx + sn * focus, dz + cs * focus
			local d2 = frontX * frontX + frontZ * frontZ
			if d2 >= shutter.riderOuter ^ 2 then
				if shifted or patch.raised[j] then
					bone.Transform = CFrame.new(ax, patch.height[j] - 0.514 * scale, az)
					patch.raised[j] = false
				end
				continue
			end
			patch.raised[j] = true
			local dist = math.sqrt(d2)
			local keep = math.clamp((shutter.riderOuter - dist) / (shutter.riderOuter - shutter.riderInner), 0, 1)
			local across, toward = dx * cs - dz * sn - shift, dx * sn + dz * cs - travel
			local bite = math.noise((s.x + dx) / palette.shoulderBite, (s.z + dz) / palette.shoulderBite, 0.24)
			local spread = across + bite * palette.trailRag
			local cut = math.clamp((reach + 0.46 - math.abs(spread)) * 1.9, 0, 1)
				* math.clamp((toward + 2.18) * 1.5, 0, 1)
				* wake
			local side = math.clamp(spread / (palette.trailCore * 1.8), -1, 1)
			local shoulder = cut * side * side
			local bank = wind - cut * side * 0.82
			local drop = 0.54 * (1 - strength)
				+ (1 - keep * keep * (3 - 2 * keep)) * 0.52
				+ 0.166 * cut * (1 - side * side)
				- shoulder * (0.038 + bite * 0.053)
				- 0.079
			local base = Vector3.new(ax, patch.height[j] - drop * scale, az)
			bone.Transform = CFrame.fromAxisAngle(back, bank) + base
		end
	end
end

return Furrow
