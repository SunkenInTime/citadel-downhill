--!native
--!optimize 2
-- fieldLight travels with the wind. The terrain has its time-zero light
-- baked in. Project only the change onto the same triangles, so the grain,
-- the dark wall lanes and the silhouettes of the blades stay intact.
local assets = game:GetService("AssetService")
local Terrain = require(script.Parent.Terrain)
local Finish = require(script.Parent.Finish)
local Units = require(script.Parent.Units)
local CloudShade = {}
CloudShade.__index = CloudShade

-- A 64 m window touches at most four ground tiles. In the rotated 96 m
-- meadow texture a tile occupies less than one repeat along both axes.
-- Each texel therefore has a unique world position within that tile.
local resolution = 40
local size = Vector2.new(resolution, resolution)
local side = 64
local cell = 96 / resolution
local cs, sn = math.cos(0.41), math.sin(0.41)

local function slot()
	local image = assets:CreateEditableImage({ Size = size })
	if not image then
		return nil
	end
	local skin = assets:CreateSurfaceAppearanceAsync({
		ColorMap = Content.fromObject(image),
		RoughnessMap = Finish.swatch(1),
	})
	skin.AlphaMode = Enum.AlphaMode.Transparency
	skin.Name = "Passing light"
	return {
		image = image,
		skin = skin,
		bytes = buffer.create(4 * resolution ^ 2),
		points = {},
		offsets = {},
		last = -math.huge,
	}
end

function CloudShade.new()
	local slots = {}
	for i = 1, 4 do
		slots[i] = slot()
		if not slots[i] then
			for _, v in slots do
				v.image:Destroy()
				v.skin:Destroy()
			end
			return nil
		end
	end
	return setmetatable({ slots = slots, cursor = 0 }, CloudShade)
end

local function bind(s, ground, x, z)
	if s.part then
		s.part:Destroy()
	end
	s.ground = ground
	s.part = nil
	if not ground then
		return
	end
	local u0 = cs * x - sn * z
	local v0 = sn * x + cs * z
	local n = 0
	for j = 0, resolution - 1 do
		local v = ((j + 0.5) * cell - v0 + 48) % 96 - 48
		for i = 0, resolution - 1 do
			local u = ((i + 0.5) * cell - u0 + 48) % 96 - 48
			local dx, dz = cs * u + sn * v, cs * v - sn * u
			if math.max(math.abs(dx), math.abs(dz)) <= side / 2 + cell * 1.6 then
				n += 1
				local px, pz = x + dx, z + dz
				s.points[n] = vector.create(px, Terrain.cloud(px, pz, 0), pz)
				s.offsets[n] = (i + j * resolution) * 4
			end
		end
	end
	s.n, s.last = n, -math.huge
	local part = ground:Clone()
	part.Name = "Cloud light"
	local grass = part:FindFirstChildOfClass("SurfaceAppearance")
	if grass then
		grass:Destroy()
	end
	part.TextureContent = Content.none
	part.Transparency = 0.04
	-- The near root sheet sits 18 mm over the main mesh. Stay above
	-- both or a bright square cuts through the shadow at its boundary.
	part.CFrame += Vector3.new(0, 0.031 * Units.studs, 0)
	s.skin:Clone().Parent = part
	s.part = part
end

local function expose(s, x, z, t, point)
	local px = s.bytes
	buffer.fill(px, 0, 0)
	for i = 1, s.n do
		local p = s.points[i]
		local d2 = (p.X - x) ^ 2 + (p.Z - z) ^ 2
		if d2 >= 1024 then
			continue
		end
		local change = Terrain.cloud(p.X, p.Z, t) - p.Y
		local k = math.min(1, (1024 - d2) / 580)
		-- The roots under the wheels already follow the moving sun.
		local gap = math.min(1, ((p.X - point.X) ^ 2 + (p.Z - point.Z) ^ 2) / 75)
		local fade = k * k * (3 - 2 * k) * gap * gap * (3 - 2 * gap)
		local color = if change > 0 then 0x4CDCB7 else 0x261805
		local alpha = fade * (if change > 0 then change * 0.24 else -change * 0.66)
		buffer.writeu32(px, s.offsets[i], color + math.round(255 * alpha) * 0x1000000)
	end
	s.image:WritePixelsBuffer(Vector2.zero, size, px)
	if not s.part.Parent then
		s.part.Parent = s.ground
	end
	s.last = t
end

function CloudShade:update(terrain, point, view, t, reset)
	local x, z = point.X + view.X * 10, point.Z + view.Z * 10
	local a, b = math.floor(x / side - 0.5), math.floor(z / side - 0.5)
	self.cursor = self.cursor % 4 + 1
	for j = b, b + 1 do
		for i = a, a + 1 do
			local id = i % 2 + 2 * (j % 2) + 1
			local s = self.slots[id]
			local tile = terrain.tiles[i .. ":" .. j]
			local ground = if tile then tile.part else nil
			if ground and ground.Name == "Causeway" then
				ground = nil
			end
			if s.ground ~= ground then
				bind(s, ground, (i + 0.5) * side, (j + 0.5) * side)
			end
			if not ground then
				continue
			end
			-- Refresh a quadrant per render. A rebase or teleport can
			-- never show the previous patch's lighting at its new site.
			if reset or s.last == -math.huge or t < s.last or (id == self.cursor and t - s.last >= 0.05) then
				expose(s, x, z, t, point)
			end
		end
	end
end

function CloudShade:clear()
	for _, s in self.slots do
		if s.ground then
			bind(s, nil, 0, 0)
		end
	end
end

return CloudShade
