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
local top = 896 / 24
local function rgb(hex) return Color3.fromRGB(bit32.rshift(hex, 16), bit32.extract(hex, 8, 8), bit32.band(hex, 255)) end
local function direction(angle, elevation)
	local az, el = math.rad(angle), math.rad(elevation)
	local r = math.cos(el)
	return Vector3.new(math.sin(az) * r, math.sin(el), -math.cos(az) * r)
end

-- A curved strip viewed from the inside. Faces point into the dome. Vertices
-- at adjacent boundaries share the same rays, regardless of the camera lens.
local function strip(width, rows, clouds, yard)
	local radius = if yard then 101 else 576
	local mesh = Mesh.editable()
	local middle = direction(0, (rows[1][1] + rows[#rows][1]) / 2) * radius
	local prev, prevAttr
	for j, row in rows do
		local verts, attributes = {}, {}
		local color = if yard then Color3.fromHex("DDEAFB"):Lerp(Color3.fromHex("7099D5"), math.clamp(row[1] / 22, 0, 1)) else rgb(row[2])
		local id = if clouds then nil else mesh:AddColor(color, 1)
		for i = 0, 16 do
			local elevation = row[1] + (if j == 1 then -0.018 elseif j == #rows then 0.018 else 0)
			local dir = direction((width + 0.03) * (i / 16 - 0.5), elevation)
			local v = mesh:AddVertex(dir * radius - middle)
			local attr = id or mesh:AddUV(Vector2.new(0.001 + i / 16 * 0.998, 0.999 - row[1] / top * 0.998))
			verts[i], attributes[i] = v, attr
			if prev and i > 0 then
				local a = mesh:AddTriangle(prev[i - 1], prev[i], v)
				local b = mesh:AddTriangle(prev[i - 1], v, verts[i - 1])
				local paint = if clouds then mesh.SetFaceUVs else mesh.SetFaceColors
				paint(mesh, a, { prevAttr[i - 1], prevAttr[i], attr })
				paint(mesh, b, { prevAttr[i - 1], attr, attributes[i - 1] })
			end
		end
		prev, prevAttr = verts, attributes
	end
	return Mesh.part(mesh, "Sky", true), CFrame.new(middle)
end

local function addSky(self, yard)
	local middle, cloud = {}, {}
	local zenith = { { top, 0x1d38b2 }, { 52, 0x182c9b }, { 65, 0x142990 }, { 78, 0x12278b }, { 90, 0x112585 } }
	local low = { { -90, 0x598129 }, { -77, 0x598129 }, { -64, 0x598129 }, { -48, 0x598129 } }
	local foot = { { -48, 0x598129 }, { -38, 0x598129 }, { -20, 0x598129 }, { -5, 0x6f9538 },
		{ -3.3, 0x97ad77 }, { -3.2, 0xcdc6fa }, { 0, 0xcdc6fa } }
	for _, row in look.SKY_STOPS do if row[1] >= 0 and row[1] < top then table.insert(middle, row) end end
	table.insert(middle, zenith[1])
	for i = 0, 12 do table.insert(cloud, { i * top / 12, 0xffffff }) end
	local function add(part, cf)
		part.CFrame = cf
		part.Parent = self.dome
	end
	for _, width in { 32, 28 } do
		for _, rows in { low, foot, middle, zenith } do
			local clouds = not yard and rows == middle and width == 32
			local template, origin = strip(width, if clouds then cloud else rows, clouds, yard)
			for i = 1, 6 do
				local center = (if width == 32 then -110 else 82) + width * (i - 0.5)
				local part = template:Clone()
				if clouds then
					local image = assert(assets:CreateEditableImage({ Size = Vector2.new(768, 896) }))
					image:WritePixelsBuffer(Vector2.zero, image.Size, Data.read("Cloud" .. i))
					part.TextureContent = Mesh.freeze(image)
				end
				add(part, CFrame.Angles(0, math.rad(-center), 0) * origin)
			end
			template:Destroy()
		end
	end
	self.dome.WorldPivot = CFrame.identity
end

local ports = {
	{-166,342,-279,147,1.18,0.46}, {-306,377,-471,128,0.67,0.41}, {-413,419,-565,152,0.91,0.27},
	{-183,309,-1020,136,1.12,-1.3}, {-350,313,-1150,150,0.68,-1.6}, {-137,221,-1730,116,1,-2.3},
	{-328,240,-1960,161,0.77,1.5}, {-248,312,-2770,100,1.08,0.62}, {-362,171,-2920,142,0.7,0.42},
	{-393,154,-2985,131,0.62,0.21},
}

function Horizon.new(parent, yard)
	local self = setmetatable({ parent = parent, ships = {} }, Horizon)
	self.dome = Instance.new("Model")
	self.dome.Name = "Valley sky"
	addSky(self, yard)
	self.dome.Parent = parent
	if yard then return self end
	local cfg = look.CITADEL_PLACEMENT
	self.city = Mesh.place("city", parent, CFrame.new(unpack(cfg.pos)),
		Vector3.one * cfg.scale)
	self.range = {}
	for i=0,4 do
		local name = if i==0 then "alpine" else "alpine"..i
		self.range[name] = {parts=Mesh.place(name,parent,CFrame.identity),depth=i}
	end
	for _,name in {"ship","ship1","ship2","ship3","ship4"} do Mesh.prepare(name) end
	return self
end

function Horizon:update(eye, time, course, citadel)
	self.dome:PivotTo(CFrame.new(eye) * CFrame.Angles(0, -math.sin(time * 0.021) * 0.021, 0))
	if not self.city then return end
	local endless = course.kind == "endless"
	-- Distant stone retains the correct angular size and parallax but sits
	-- inside the dome. The near course and its collision space are one-to-one.
	local cfg = look.CITADEL_PLACEMENT
	local origin = if endless and citadel then Vector3.new(citadel.x,citadel.y,citadel.z) else Vector3.new(unpack(cfg.pos))
	Aerial.update(eye,origin)
	local k = 550 / math.sqrt(((origin - eye).Magnitude + 404)^2 + 1280^2)
	Mesh.move("city", self.city, CFrame.new(eye:Lerp(origin, k)) * CFrame.Angles(0, cfg.rotY, 0), Vector3.one * (k * cfg.scale))
	local offset = Vector3.zero
	if endless then
		local mz=math.round((origin.Z-cfg.pos[3])/8)*8
		offset=Vector3.new(0,endlessRecipe:endlessBaseY(mz)-300,mz)
	end
	for name,r in self.range do Mesh.range(name,r.parts,eye,offset,r.depth) end
	local seed=if course.spine then course.spine.recipe.seed else course.seed
	for i, port in ports do
		local x, y, z, r, scale, phase = unpack(port)
		if endless then
			if i>5 then if self.ships[i] then self.ships[i].parts[1].Parent=nil end;continue end
			local station = math.floor(-eye.Z/690) - 3 + i
			z = -325 - 690 * station
			x = course:wallX(z) - 169 - 138*rng:hash2(station,1,seed)
			y = course:wallBase(z) + 78 + 86*rng:hash2(station,2,seed)
			r = 85 + 61*rng:hash2(station,3,seed)
			scale = 0.7 + 0.49*rng:hash2(station,4,seed)
			phase = 6.28*rng:hash2(station,5,seed)
		end
		local hull = rng:hash2(math.round(z),52,seed)
		local t = phase + time * (3.4 + 1.86*hull) / r
		local u, v = math.sin(t), math.cos(t)
		local bob = time * 0.2 + phase * 4
		local location = Vector3.new(x + r * u, y + 3 * math.sin(bob), z - r * 0.42 * v)
		local dye = math.floor(rng:hash2(math.round(z),87,seed)*5)
		local name = if dye==0 then "ship" else "ship"..dye
		local ship = self.ships[i]
		if not ship or ship.name~=name then
			if ship then ship.parts[1]:Destroy() end
			ship = {name=name,parts=Mesh.place(name,nil,CFrame.identity)}
			self.ships[i]=ship
		end
		local parts = ship.parts
		local distance=(location-eye).Magnitude
		if distance<1200 then
			local alpha = math.clamp((distance-770)/430,0,1)
			parts[1].Transparency=alpha*alpha*(3-2*alpha)
			parts[1].Parent = self.parent
			local depth = math.min(1, 218 / math.max(1, (location - eye).Magnitude))
			local frame = CFrame.new(eye:Lerp(location, depth)) * CFrame.fromOrientation(-0.054 * u, math.atan2(-0.42 * u, v), 0.023 * math.cos(bob))
			Mesh.move(name, parts, frame, Vector3.new(0.91+0.2*hull,1.1-0.19*hull,1) * scale * depth)
		else
			parts[1].Parent = nil
		end
	end
end

return Horizon
