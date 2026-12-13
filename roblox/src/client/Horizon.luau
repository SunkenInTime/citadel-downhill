--!native
--!optimize 2
local Units = require(script.Parent.Units)
local assets = game:GetService("AssetService")
local storage = game:GetService("ReplicatedStorage")
local Mesh = require(script.Parent.Mesh)
local Aerial = require(script.Parent.Aerial)
local Data = require(script.Parent.Data)
local look = require(storage.Engine.config.look)

local rng = require(storage.Engine.core.rng)
local endlessRecipe = require(storage.Engine.world.course.endless)
local Horizon = {}
Horizon.__index = Horizon
-- Create a mesh within the 2048 stud import bound. Expand it after
-- conversion to leave room for the full course and the alpine backdrop.
local skyRadius = 1000
local stretch = 3650 / skyRadius
local top = 896 / 24

local function rgb(hex)
	return Color3.fromRGB(bit32.rshift(hex, 16), bit32.extract(hex, 8, 8), bit32.band(hex, 255))
end

local function direction(angle, elevation)
	local az, el = math.rad(angle), math.rad(elevation)
	local r = math.cos(el)
	return Vector3.new(math.sin(az) * r, math.sin(el), -math.cos(az) * r)
end

-- A curved textured cloud strip viewed from the inside. Faces point into the dome.
local skySize = Vector2.new(792, 920) -- 768 × 896 plus 12 texels on each side
local function cloudStrip(width, rows)
	local radius = skyRadius
	local mesh = Mesh.editable()
	local middle = direction(0, (rows[1][1] + rows[#rows][1]) / 2) * radius
	local prev, prevAttr
	for j, row in rows do
		local verts, attributes = {}, {}
		for i = 0, 16 do
			local elevation = row[1] + (if j == 1 then -0.018 elseif j == #rows then 0.018 else 0)
			local dir = direction((width + 0.03) * (i / 16 - 0.5), elevation)
			local v = mesh:AddVertex(dir * radius - middle)
			local u = 0.5 + (i / 16 - 0.5) * (width + 0.03) / width
			local attr =
				mesh:AddUV(Vector2.new((12 + u * 768) / skySize.X, (12 + (1 - elevation / top) * 896) / skySize.Y))
			verts[i], attributes[i] = v, attr
			if prev and i > 0 then
				local a = mesh:AddTriangle(prev[i - 1], prev[i], v)
				local b = mesh:AddTriangle(prev[i - 1], v, verts[i - 1])
				mesh:SetFaceUVs(a, { prevAttr[i - 1], prevAttr[i], attr })
				mesh:SetFaceUVs(b, { prevAttr[i - 1], attr, attributes[i - 1] })
			end
		end
		prev, prevAttr = verts, attributes
	end
	return Mesh.part(mesh, "Sky", true), CFrame.new(middle)
end

-- Append an untextured sky band slice directly into the merged dome mesh at its exact azimuth.
local function appendSkyBand(mesh, palette, width, center, rows, yard)
	local radius = if yard then 101 else skyRadius
	local prev, prevColor
	local paint = table.create(3)
	for j, row in rows do
		local verts = table.create(17)
		local colorKey = if yard then math.round(math.clamp(row[1] / 22, 0, 1) * 1000) else row[2]
		local cid = palette[colorKey]
		if not cid then
			local color = if yard
				then Color3.fromHex("DDEAFB"):Lerp(Color3.fromHex("7099D5"), math.clamp(row[1] / 22, 0, 1))
				else rgb(row[2])
			cid = mesh:AddColor(color, 1)
			palette[colorKey] = cid
		end
		local elevation = row[1] + (if j == 1 then -0.018 elseif j == #rows then 0.018 else 0)
		for i = 0, 16 do
			local dir = direction(center + (width + 0.03) * (i / 16 - 0.5), elevation)
			local v = mesh:AddVertex(dir * radius)
			verts[i] = v
			if prev and i > 0 then
				local a = mesh:AddTriangle(prev[i - 1], prev[i], v)
				local b = mesh:AddTriangle(prev[i - 1], v, verts[i - 1])
				paint[1], paint[2], paint[3] = prevColor, prevColor, cid
				mesh:SetFaceColors(a, paint)
				paint[2] = cid
				mesh:SetFaceColors(b, paint)
			end
		end
		prev, prevColor = verts, cid
	end
end

local function addSky(self, yard)
	local middle, cloud = {}, {}
	local zenith = { { top, 0x1d38b2 }, { 52, 0x182c9b }, { 65, 0x142990 }, { 78, 0x12278b }, { 90, 0x112585 } }
	local low = { { -90, 0x598129 }, { -77, 0x598129 }, { -64, 0x598129 }, { -48, 0x598129 } }
	local foot = {
		{ -48, 0x598129 },
		{ -38, 0x598129 },
		{ -20, 0x598129 },
		-- Behind a low Endless crest the far meadow dissolves into
		-- the same haze as the base of the Citadel.
		{ -10, 0x6f9538 },
		{ -7, 0x90a677 },
		{ -5.6, 0xb6b8ce },
		{ -3.3, 0xcdc6fa },
		{ 0, 0xcdc6fa },
	}
	for _, row in look.SKY_STOPS do
		if row[1] >= 0 and row[1] < top then table.insert(middle, row) end
	end
	table.insert(middle, zenith[1])
	for i = 0, 12 do
		table.insert(cloud, { i * top / 12, 0xffffff })
	end

	local skyParts = {}
	-- Merge all 42 untextured strips (or all 48 in yard) into a single MeshPart.
	local domeMesh = Mesh.editable()
	local palette = {}
	for _, width in { 32, 28 } do
		local baseAz = if width == 32 then -110 else 82
		for _, rows in { low, foot, middle, zenith } do
			local clouds = not yard and rows == middle and width == 32
			if clouds then
				local template, origin = cloudStrip(width, cloud)
				for i = 1, 6 do
					local center = baseAz + width * (i - 0.5)
					local part = template:Clone()
					local image = assert(assets:CreateEditableImage({ Size = skySize }))
					image:WritePixelsBuffer(Vector2.zero, image.Size, Data.read("Cloud" .. i))
					part.TextureContent = Mesh.freeze(image)
					local cf = CFrame.Angles(0, math.rad(-center), 0) * origin
					part.Size *= stretch
					cf += cf.Position * (stretch - 1)
					part.CFrame = Units.frame(cf)
					part.Parent = self.dome
					table.insert(skyParts, { part = part, baseCF = Units.frame(cf) })
				end
				template:Destroy()
			else
				for i = 1, 6 do
					local center = baseAz + width * (i - 0.5)
					appendSkyBand(domeMesh, palette, width, center, rows, yard)
				end
			end
		end
	end
	local domePart = Mesh.part(domeMesh, "Sky", true)
	domePart.Size *= stretch
	domePart.CFrame = CFrame.identity
	domePart.Parent = self.dome
	table.insert(skyParts, { part = domePart, baseCF = CFrame.identity })
	self.skyParts = skyParts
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
	self.dome = Instance.new("Folder")
	self.dome.Name = "Valley sky"
	addSky(self, yard)
	self.dome.Parent = parent
	if yard then return self end

	local cfg = look.CITADEL_PLACEMENT
	local cityParts = Mesh.place("city", parent, CFrame.new(unpack(cfg.pos)), Vector3.one * cfg.scale)
	local cityMeta = Mesh.prepare("city")
	local cityChunks = table.create(#cityParts)
	for i = 1, #cityParts do
		cityChunks[i] = { part = cityParts[i], center = cityMeta[i].center, size = cityMeta[i].size * Units.studs }
	end
	-- Like the WebGPU brass, the meridian can bloom above the stone.
	-- Give it the same transform and depth as the arch at every distance.
	local metal = Mesh.prepare("meridian")[1]
	local rose = metal.part:Clone()
	rose.Material = Enum.Material.Neon
	rose.Color = Color3.fromHex("B39085")
	rose.Parent = parent
	table.insert(cityParts, rose)
	table.insert(cityChunks, { part = rose, center = metal.center, size = metal.size * Units.studs })
	self.city = cityParts
	self.cityChunks = cityChunks
	self.cityK = -1
	self.cityOrigin = Vector3.new(unpack(cfg.pos))
	self.cityRot = CFrame.Angles(0, cfg.rotY, 0)

	local alpineChunks = {}
	self.range = {}
	for i = 0, 4 do
		local name = if i == 0 then "alpine" else "alpine" .. i
		local parts = Mesh.place(name, parent, CFrame.identity)
		local meta = Mesh.prepare(name)
		self.range[name] = { parts = parts, depth = i }
		local depthConst = 3248 + i * 58
		for j = 1, #parts do
			local item = meta[j]
			local sizeMag = item.size.Magnitude
			table.insert(alpineChunks, {
				part = parts[j],
				center10 = item.center * 10,
				size10 = item.size * (10 * Units.studs),
				sizeMag41 = sizeMag * 4.1,
				cullRadius = sizeMag * 6.5,
				depthConst = depthConst,
				lastK = -1,
			})
		end
	end
	self.alpineChunks = alpineChunks

	self.shipMeta = {}
	self.portCache = {}
	self.portSeed = nil
	for _, name in { "ship", "ship1", "ship2", "ship3", "ship4" } do
		local meta = Mesh.prepare(name)
		self.shipMeta[name] = meta[1]
	end
	return self
end

function Horizon:update(eye, time, course, citadel)
	local moveParts, moveCFrames = self.moveParts, self.moveCFrames
	local n = 0

	local domeCF = CFrame.new(eye * Units.studs) * CFrame.Angles(0, -math.sin(time * 0.021) * 0.021, 0)
	local skyParts = self.skyParts
	for i = 1, #skyParts do
		local sp = skyParts[i]
		n += 1
		moveParts[n] = sp.part
		moveCFrames[n] = domeCF * sp.baseCF
	end

	if not self.city then
		if n > 0 then
			for i = n + 1, self.prevMoveCount do
				moveParts[i] = nil
				moveCFrames[i] = nil
			end
			self.prevMoveCount = n
			workspace:BulkMoveTo(moveParts, moveCFrames, Enum.BulkMoveMode.FireCFrameChanged)
		end
		return
	end

	local endless = course.kind == "endless"
	-- Distant stone retains the correct angular size and parallax but sits
	-- inside the dome. The near course and its collision space are one-to-one.
	local cfg = look.CITADEL_PLACEMENT
	local origin = if endless and citadel then Vector3.new(citadel.x, citadel.y, citadel.z) else self.cityOrigin
	Aerial.update(eye, origin)

	local kCity = math.min(1, 3200 / math.sqrt(((origin - eye).Magnitude + 475) ^ 2 + 1565 ^ 2))
	local cityScale = kCity * cfg.scale
	local resizeCity = math.abs(kCity - self.cityK) > 0.00013
	if resizeCity then
		self.cityK = kCity
	else
		cityScale = self.cityK * cfg.scale
	end
	local cityFrame = CFrame.new(eye:Lerp(origin, kCity)) * self.cityRot
	local cityChunks = self.cityChunks
	for i = 1, #cityChunks do
		local ch = cityChunks[i]
		if resizeCity then ch.part.Size = ch.size * cityScale end
		n += 1
		moveParts[n] = ch.part
		moveCFrames[n] = Units.frame(cityFrame * CFrame.new(ch.center * cityScale))
	end

	local offset = Vector3.zero
	if endless then
		local mz = math.round((origin.Z - cfg.pos[3]) / 8) * 8
		offset = Vector3.new(0, endlessRecipe:endlessBaseY(mz) - 300, mz)
	end

	local cam = workspace.CurrentCamera
	local lookVec, rightVec, tanH
	if cam then
		local cf = cam.CFrame
		lookVec, rightVec = cf.LookVector, cf.RightVector
		local vp = cam.ViewportSize
		tanH = math.tan(math.rad(cam.FieldOfView * 0.5)) * (vp.X / math.max(1, vp.Y)) * 1.15
	end
	local alpineChunks = self.alpineChunks
	for i = 1, #alpineChunks do
		local ch = alpineChunks[i]
		local relative = ch.center10 + offset - eye
		if lookVec then
			local fwd = vector.dot(relative, lookVec)
			if fwd < -ch.cullRadius then continue end
			local side = vector.dot(relative, rightVec)
			if math.abs(side) > (if fwd > 0 then fwd * tanH else 0) + ch.cullRadius then continue end
		end
		local k = math.floor(ch.depthConst / (vector.magnitude(relative) + ch.sizeMag41) * 256) * (1 / 256)
		if k ~= ch.lastK then
			ch.lastK = k
			ch.part.Size = ch.size10 * k
		end
		n += 1
		moveParts[n] = ch.part
		moveCFrames[n] = CFrame.new((eye + relative * k) * Units.studs)
	end

	local seed = if course.spine then course.spine.recipe.seed else course.seed
	if self.portSeed ~= seed then
		self.portSeed = seed
		table.clear(self.portCache)
	end
	local portCache = self.portCache
	local shipMeta = self.shipMeta
	for i = 1, #ports do
		local port = ports[i]
		local x, y, z, r, scale, phase = port[1], port[2], port[3], port[4], port[5], port[6]
		if endless then
			if i > 5 then
				local existing = self.ships[i]
				if existing and existing.shown then
					existing.part.Parent = nil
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
		if not ship or ship.name ~= name then
			if ship then ship.part:Destroy() end
			local parts = Mesh.place(name, nil, CFrame.identity)
			local meta = shipMeta[name]
			ship = {
				name = name,
				parts = parts,
				part = parts[1],
				center = meta.center,
				size = meta.size * Units.studs,
				shown = false,
				lastTrans = -1,
				lastScale = -1,
			}
			self.ships[i] = ship
		end
		local part = ship.part
		local distance = vector.magnitude(location - eye)
		if distance < 1200 then
			local alpha = math.clamp((distance - 770) * (1 / 430), 0, 1)
			local trans = alpha * alpha * (3 - 2 * alpha)
			if math.abs(trans - ship.lastTrans) > 0.002 then
				ship.lastTrans = trans
				part.Transparency = trans
			end
			if not ship.shown then
				ship.shown = true
				part.Parent = self.parent
			end
			local depth = math.min(1, 218 / math.max(1, distance))
			local sd = scale * depth
			local scaleVec = Vector3.new(info.sx * sd, info.sy * sd, sd)
			if math.abs(sd - ship.lastScale) > 0.0015 then
				ship.lastScale = sd
				part.Size = ship.size * scaleVec
			end
			local frame = CFrame.new(eye:Lerp(location, depth))
				* CFrame.fromOrientation(-0.054 * u, math.atan2(-0.42 * u, v), 0.023 * math.cos(bob))
			n += 1
			moveParts[n] = part
			moveCFrames[n] = Units.frame(frame * CFrame.new(ship.center * scaleVec))
		elseif ship.shown then
			ship.shown = false
			part.Parent = nil
		end
	end

	if n > 0 then
		for i = n + 1, self.prevMoveCount do
			moveParts[i] = nil
			moveCFrames[i] = nil
		end
		self.prevMoveCount = n
		workspace:BulkMoveTo(moveParts, moveCFrames, Enum.BulkMoveMode.FireCFrameChanged)
	end
end

return Horizon
