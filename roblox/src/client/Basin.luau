--!native
--!optimize 2
local Units = require(script.Parent.Units)
local sample = require(script.Parent.Field).height

-- A continuous low-detail copy of the whole descent sits beneath the
-- streamed surface. A camera on the lip of a jump can see all the way to
-- the city, even when the detailed tiles below are being replaced.
local Grid = require(script.Parent.TileGrid)
local Terrain = require(script.Parent.Terrain)
local Basin = {}
local grass, light = Color3.fromHex("365640"), Color3.fromHex("CDC650")
local shade, far = Color3.fromHex("416E59"), Color3.fromHex("B1B4D7")
local mist = Color3.fromHex("CCC9FA")
local function smooth(a, b, x)
	local u = math.clamp((x - a) / (b - a), 0, 1)
	return u * u * (3 - 2 * u)
end

local cs, sn = math.cos(0.41), math.sin(0.41)

local function section(course, x0, z0)
	local hf = course.hf
	local data = hf.h.data
	local width, rows = 81, 65
	local positions, colors, uv = table.create(width * rows), table.create(width * rows), table.create(width * rows)
	local center = Vector3.new(x0 + 480, course:wallBase(z0 - 320), z0 - 320)
	for j = 0, rows - 1 do
		local z = z0 - j * 10
		local wall = course:wallX(z)
		local xWall = course:wallBase(z)
		for i = 0, width - 1 do
			local x = x0 + i * 12
			local h = sample(hf, data, x, z)
			local shadow, value = Terrain.light(hf, x, z, wall)
			local albedo = grass:Lerp(light, value):Lerp(shade, shadow)
			-- Tuck the coarse surface beneath sharp crests and the road.
			local floor = math.min(
				h,
				sample(hf, data, x + 5, z),
				sample(hf, data, x - 5, z),
				sample(hf, data, x, z + 5),
				sample(hf, data, x, z - 5)
			) - 2.7
			if x > wall - 18 and x < wall + 18 then floor = math.min(floor, xWall - 2) end
			-- The final, open spur has no cliff to hide the east edge
			-- of the heightfield. Round off its skyline outside the
			-- retaining wall, under the fully detailed terrain.
			if x > wall + 92 then
				local shoulder = smooth(wall + 92, 207, x)
				floor -= math.max(0, floor - xWall) * shoulder * 0.32
			end
			if x < hf.x0 then
				floor += (x - hf.x0) * 0.038
				albedo = albedo:Lerp(far, smooth(380, 755, -x) * 0.76)
			end
			if z < -3290 then
				local k = smooth(3290, 3500, -z)
				-- The lower town is on a ledge at the Citadel's base.
				floor += (23 + math.noise(x / 87, z / 152) * 4 - floor) * k
				albedo = albedo:Lerp(mist, k * 0.82)
			end
			local index = j * width + i + 1
			positions[index] = Vector3.new(x, floor, z) - center
			colors[index] = albedo
			uv[index] = Vector2.new((cs * x - sn * z) / 96, (sn * x + cs * z) / 96)
		end
	end
	local part = Grid.part(Grid.new(width, rows, false), "Lower valley", positions, colors, uv)
	Terrain.dress(part)
	part.CFrame = CFrame.new(center * Units.studs)
	return part
end

function Basin.place(parent, course)
	if course.kind == "endless" then return end
	for i = 0, 6 do
		section(course, -744, 240 - i * 640).Parent = parent
	end
end

return Basin
