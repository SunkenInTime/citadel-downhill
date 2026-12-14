--!native
--!optimize 2
local Units = require(script.Parent.Units)
local storage = game:GetService("ReplicatedStorage")
local Mesh = require(script.Parent.Mesh)
local Aerial = require(script.Parent.Aerial)
local look = require(storage.Engine.config.look)

local rng = require(storage.Engine.core.rng)
local endlessRecipe = require(storage.Engine.world.course.endless)
local Horizon = {}
Horizon.__index = Horizon

-- Keep even the far snowfields within the automatic draw distance.
-- One camera-relative scale preserves the angular size, parallax and
-- hidden surfaces of all five ranges as the rider descends.
local rangeScale = 0.34
-- A real environment map keeps the cloud colours out of the sun pass and
-- puts the same blue sky and green valley into polished surfaces.
local function skybox(yard)
	local sky = Instance.new("Sky")
	sky.Name = if yard then "YardSky" else "ValleySky"
	sky.CelestialBodiesShown = false
	sky.StarCount = 0
	local n = if yard then 128 else 1024
	local size = Vector2.new(n, n)
	for _, side in { "Front", "Left", "Back", "Right", "Up", "Down" } do
		sky["Skybox" .. side .. "Content"] = Mesh.texture(sky.Name .. side, size)
	end
	return sky
end

local ports = {
	{ -166, 342, -279, 147, 1.18, 0.46 },
	{ -306, 377, -471, 128, 0.67, 0.41 },
	{ -413, 419, -565, 152, 0.91, 0.27 },
	{ -183, 309, -1020, 136, 1.12, -1.3 },
	{ -350, 313, -1150, 150, 0.68, -1.6 },
	{ -137, 221, -1730, 116, 1, -2.3 },
	{ -328, 240, -1960, 161, 0.77, 1.5 },
	{ -248, 312, -2770, 100, 1.08, 0.62 },
	{ -362, 171, -2920, 142, 0.7, 0.42 },
	{ -393, 154, -2985, 131, 0.62, 0.21 },
}

function Horizon.new(parent, yard)
	local self = setmetatable({
		parent = parent,
		ships = {},
		moveParts = {},
		moveCFrames = {},
		prevMoveCount = 0,
	}, Horizon)
	self.sky = skybox(yard)
	if yard then
		return self
	end

	local cfg = look.CITADEL_PLACEMENT
	self.cityOrigin = Vector3.new(unpack(cfg.pos))
	self.cityRot = CFrame.Angles(0, cfg.rotY, 0)
	self.city = Instance.new("Model")
	self.city.Name = "Citadel"
	local where = CFrame.new(self.cityOrigin) * self.cityRot
	self.city.WorldPivot = Units.frame(where)
	local size = Vector3.one * cfg.scale
	Mesh.place("city", self.city, where, size)
	-- The gold meridian has the same origin and depth as the main arch.
	local rose = Mesh.place("meridian", self.city, where, size, Color3.fromHex("B5A3A9"))[1]
	rose.Material = Enum.Material.Neon
	self.city.Parent = parent
	self.origin = self.cityOrigin

	-- All five massifs share one frame. Scaling the chunks individually
	-- makes the distant foothills cross in front of the snowy ridges.
	self.range = Instance.new("Model")
	self.range.Name = "Alpine range"
	self.range.WorldPivot = CFrame.identity
	self.rangeOffset = Vector3.zero
	for i = 0, 4 do
		local name = if i == 0 then "alpine" else "alpine" .. i
		Mesh.place(name, self.range, CFrame.identity, Vector3.one * (10 * rangeScale))
	end
	self.range.Parent = parent

	self.shipMeta = {}
	self.portCache = {}
	self.portSeed = nil
	for _, name in { "ship", "ship1", "ship2", "ship3", "ship4" } do
		local pieces = table.clone(Mesh.prepare("shipHull"))
		for _, id in { name, name .. "Flag" } do
			for _, item in Mesh.prepare(id) do
				table.insert(pieces, item)
			end
		end
		self.shipMeta[name] = pieces
	end
	return self
end

-- The hull, sail dye and pennants share a pivot. Keep the original
-- dimensions so the rigging stays attached as the ship crosses a hill.
-- Even the furthest visible port fits within 158 studs of the camera.
local function launch(name, templates)
	local model = Instance.new("Model")
	model.Name = "Skyship"
	-- Keep the skinned pennants in step with their moving hull.
	Mesh.isolate(model)
	local parts, pins = {}, {}
	for i, item in templates do
		local part = item.part:Clone()
		parts[i] = part
		for _, bone in part:GetChildren() do
			if bone:IsA("Bone") then
				local id = tonumber(bone.Name:sub(4))
				if Mesh.pennants[id][1] > 0 then
					pins[id] = bone
				end
			end
		end
		part.Parent = model
	end
	return { name = name, body = model, parts = parts, pins = pins, centers = {}, lastTrans = -1 }
end

-- One travelling wave for all three ribbons, evaluated once per frame
-- for the whole fleet. Distance and phase come from the source UVs.
local lift = {}
local function waves(time)
	for i, station in Mesh.pennants do
		local d = station[1]
		local p = d * 0.76 + station[2] - time * 4.6
		lift[i] = (math.sin(p) + math.sin(p * 1.9) * 0.26) * d * 0.055 * Units.studs
	end
end

function Horizon:update(eye, time, course, citadel)
	local moveParts, moveCFrames = self.moveParts, self.moveCFrames
	local n = 0

	if not self.city then
		return
	end
	-- Quantize in angular space. A quarter texel of drift is below the
	-- resolution of the cloud bank, even at the top graphics setting.
	local yaw = math.round(-math.sin(time * 0.021) * 1.2 * 64) / 64
	if self.yaw ~= yaw then
		self.sky.SkyboxOrientation = Vector3.new(0, yaw, 0)
		self.yaw = yaw
	end

	local endless = course.kind == "endless"
	local origin = if endless and citadel then Vector3.new(citadel.x, citadel.y, citadel.z) else self.cityOrigin
	Aerial.update(eye, origin)
	-- The city only moves when Endless advances the valley.
	if self.origin ~= origin then
		self.origin = origin
		self.city:PivotTo(Units.frame(CFrame.new(origin) * self.cityRot))
		local offset = Vector3.zero
		if endless then
			local mz = math.round((origin.Z - self.cityOrigin.Z) / 8) * 8
			offset = Vector3.new(0, endlessRecipe:endlessBaseY(mz) - 300, mz)
		end
		self.rangeOffset = offset
	end
	local pivot = eye:Lerp(self.rangeOffset, rangeScale)
	if self.rangePivot ~= pivot then
		self.range:PivotTo(CFrame.new(pivot * Units.studs))
		self.rangePivot = pivot
	end

	local cam = workspace.CurrentCamera
	local lookVec, rightVec, upVec, tanH, tanV, sideMargin, heightMargin
	if cam then
		local cf = cam.CFrame
		lookVec, rightVec, upVec = cf.LookVector, cf.RightVector, cf.UpVector
		local vp = cam.ViewportSize
		tanV = math.tan(math.rad(cam.FieldOfView * 0.5)) * 1.15
		tanH = tanV * (vp.X / math.max(1, vp.Y))
		-- Distance to each slanted frustum plane in world metres.
		sideMargin, heightMargin = math.sqrt(1 + tanH * tanH), math.sqrt(1 + tanV * tanV)
	end
	local seed = if course.spine then course.spine.recipe.seed else course.seed
	if self.portSeed ~= seed then
		self.portSeed = seed
		table.clear(self.portCache)
	end
	local portCache = self.portCache
	local shipMeta = self.shipMeta
	waves(time)
	for i = 1, #ports do
		local port = ports[i]
		local x, y, z, r, scale, phase = port[1], port[2], port[3], port[4], port[5], port[6]
		if endless then
			if i > 5 then
				local existing = self.ships[i]
				if existing and existing.shown then
					existing.body.Parent = nil
					existing.shown = false
				end
				continue
			end
			local station = math.floor(-eye.Z / 690) - 3 + i
			z = -325 - 690 * station
			x = course:wallX(z) - 169 - 138 * rng:hash2(station, 1, seed)
			y = course:wallBase(z) + 78 + 86 * rng:hash2(station, 2, seed)
			r = 85 + 61 * rng:hash2(station, 3, seed)
			scale = 0.7 + 0.49 * rng:hash2(station, 4, seed)
			phase = 6.28 * rng:hash2(station, 5, seed)
		end
		local zRound = math.round(z)
		local info = portCache[zRound]
		if not info then
			local hull = rng:hash2(zRound, 52, seed)
			local dye = math.floor(rng:hash2(zRound, 87, seed) * 5)
			local name = if dye == 0 then "ship" else "ship" .. dye
			info = {
				hull = hull,
				name = name,
				rateMul = 3.4 + 1.86 * hull,
				sx = 0.91 + 0.2 * hull,
				sy = 1.1 - 0.19 * hull,
			}
			portCache[zRound] = info
		end
		local t = phase + time * info.rateMul / r
		local u, v = math.sin(t), math.cos(t)
		local bob = time * 0.2 + phase * 4
		local location = Vector3.new(x + r * u, y + 3 * math.sin(bob), z - r * 0.42 * v)
		local name = info.name
		local ship = self.ships[i]
		local relative = location - eye
		local distance = vector.magnitude(relative)
		-- The stern ribbon reaches 43m from the pivot before hull
		-- variation and sway. Never retire it on a centre-point test.
		local radius = 56 * scale
		local depth = if lookVec then vector.dot(relative, lookVec) else 0
		if
			distance >= 1260
			or (
				lookVec
				and (
					depth < -radius
					or math.abs(vector.dot(relative, rightVec)) > depth * tanH + radius * sideMargin
					or math.abs(vector.dot(relative, upVec)) > depth * tanV + radius * heightMargin
				)
			)
		then
			if ship and ship.shown then
				ship.shown = false
				ship.body.Parent = nil
			end
			continue
		end
		local templates = shipMeta[name]
		if not ship or ship.name ~= name then
			if ship then
				ship.body:Destroy()
			end
			ship = launch(name, templates)
			self.ships[i] = ship
		end
		if ship.port ~= info then
			ship.port = info
			local size = Vector3.new(info.sx * scale, info.sy * scale, scale)
			ship.size = size
			for j, part in ship.parts do
				part.Size = templates[j].size * size * Units.studs
				ship.centers[j] = templates[j].center * size
			end
		end
		local alpha = math.clamp((distance - 1050) / 210, 0, 1)
		local trans = alpha * alpha * (3 - 2 * alpha)
		if math.abs(trans - ship.lastTrans) > 0.002 then
			ship.lastTrans = trans
			for _, part in ship.parts do
				part.Transparency = trans
			end
		end
		if not ship.shown then
			ship.shown = true
			ship.body.Parent = self.parent
		end
		local frame = CFrame.new(location)
			* CFrame.fromOrientation(-0.054 * u, math.atan2(-0.42 * u, v), 0.023 * math.cos(bob))
		for j, part in ship.parts do
			n += 1
			moveParts[n] = part
			moveCFrames[n] = Units.frame(frame * CFrame.new(ship.centers[j]))
		end
		for id, bone in ship.pins do
			local h = lift[id]
			bone.Transform = CFrame.new(0, h * ship.size.Y, h * 0.36 * ship.size.Z)
		end
	end

	for i = n + 1, self.prevMoveCount do
		moveParts[i] = nil
		moveCFrames[i] = nil
	end
	self.prevMoveCount = n
	if n > 0 then
		workspace:BulkMoveTo(moveParts, moveCFrames, Enum.BulkMoveMode.FireCFrameChanged)
	end
end

return Horizon
