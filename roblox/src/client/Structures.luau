-- Kit placements are the same records the simulator indexes. Even in Endless
-- a new chunk gets its geometry from the live generator, never a second layout.
local Mesh = require(script.Parent.Mesh)
local Shapes = require(script.Parent.Shapes)
local Ledges = require(script.Parent.Ledges)
local Structures = {}
Structures.__index = Structures
local Regalia = require(script.Parent.Regalia)

local vine
local function hangingGarden()
	local vertex, tri, quad, finish = Shapes.batch()
	local random = Random.new(57)
	local shade, green, sage = Color3.fromHex("0E2A2B"), Color3.fromHex("235139"), Color3.fromHex("799F40")
	for i = 1, 320 do
		local z = random:NextNumber(-23.95, 0)
		local y = 12.67 - random:NextNumber(0, 1.5)
		local l = (1.3 + math.noise(z / 3, 0.8) * 1.6) * random:NextNumber(0.4, 3.4)
		local a = Vector3.new(-0.82, y + 0.3, z)
		local b = Vector3.new(-0.42, y - l, z + random:NextNumber(-0.4, 0.4))
		local w = Vector3.zAxis * random:NextNumber(0.04, 0.19)
		local color = green:Lerp(sage, random:NextNumber(0, 0.43))
		tri(vertex(a + w, color), vertex(a - w, shade), vertex(b, green))
		for j = 1, 4 do
			local p = a:Lerp(b, random:NextNumber()) - Vector3.xAxis * 0.08
			local h = Vector3.yAxis * random:NextNumber(0.05, 0.21)
			quad(vertex(p + h, color), vertex(p + w, color), vertex(p - h, shade), vertex(p - w, green))
		end
	end
	return finish("Hanging garden")
end

local function place(self, p)
	local parent = Instance.new("Folder")
	parent.Name = p.asset
	Mesh.kit(p, parent)
	local f = CFrame.new(p.x, p.y, p.z) * CFrame.Angles(0, p.rotY, 0)
	local wall=string.sub(p.asset,1,4)=="wall"
	if wall or p.asset=="gate" or p.asset=="turretL" or p.asset=="turretLB" then
		self.regalia:mount(p,parent,f)
	end
	if p.asset=="wallC" then
		local grille=table.clone(p)
		grille.asset="grille"
		Mesh.kit(grille,parent)
	end
	if wall and not p.corner then
		vine = vine or hangingGarden()
		local moss = vine:Clone()
		moss.CFrame = f * CFrame.new(0,12.7,0) * CFrame.Angles(math.atan(p.shear),0,0) * CFrame.new(0,-12.7,0)
		moss.Parent = parent
	end
	return parent
end

function Structures.new(parent, course)
	return setmetatable({ parent = parent, course = course, visible = {}, cliffs = {}, shelves = {}, rings = {}, regalia = Regalia.new(course) }, Structures)
end

function Structures:build(point)
	local c = self.course
	local z = math.floor(point.Z / 20) * 20
	self.last = z
	local want = {}
	for _, p in c.placements do
		local cliff = string.sub(p.asset, 1, 5) == "cliff"
		local ahead = z - p.z
		if ahead > (if cliff then 1180 else 410) or ahead < -178 then continue end
		want[p] = true
		if not self.visible[p] then
			local folder = place(self, p)
			if not self.parent.Parent then folder:Destroy(); return end
			folder.Parent = self.parent
			self.visible[p] = folder
			if cliff then
				self.cliffs[p] = folder:GetChildren()
				self.shelves[p] = Ledges.place(folder,c,p)
			end
		end
	end
	for p, folder in self.visible do
		if not want[p] then folder:Destroy(); self.visible[p] = nil; self.cliffs[p] = nil; self.shelves[p] = nil end
	end
	for _, r in c.rings do
		if math.abs(z - r.z) < 230 and not self.rings[r] then
			self.rings[r] = Shapes.ring(self.parent,r)
		end
	end
	for r, part in self.rings do
		if math.abs(z - r.z) > 270 then part:Destroy(); self.rings[r] = nil end
	end
end

function Structures:horizon(eye)
	-- The rock corridor extends more than a kilometre beyond the riding
	-- window. Preserve its angular silhouettes inside the local sky dome.
	for p, parts in self.cliffs do
		local pos = Vector3.new(p.x, p.y, p.z)
		local k = math.min(1, 362 / math.max(1, (pos - eye).Magnitude))
		local cf = CFrame.new(eye:Lerp(pos, k)) * CFrame.Angles(0, p.rotY, 0)
		Mesh.move(p.asset, parts, cf, Vector3.new(p.sx, p.sy, p.sz) * k)
		if self.shelves[p] then Ledges.move(self.shelves[p],cf,k) end
	end
end

function Structures:update(point, rider, eye, time)
	Ledges.flow(time)
	self.regalia:update(time,eye)
	self:horizon(eye)
	if not self.busy and (not self.last or math.abs(point.Z - self.last) > 22) then
		self.busy = true
		task.spawn(function()
			self:build(point)
			self.busy = false
		end)
	end
	for r, part in self.rings do
		Shapes.wind(part,r,eye,time,rider.collectedRings:has(r))
	end
end

return Structures
