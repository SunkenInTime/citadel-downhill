--!native
--!optimize 2
-- Kit placements are the same records the simulator indexes. Even in Endless
-- a new chunk gets its geometry from the live generator, never a second layout.
local Mesh = require(script.Parent.Mesh)
local Units = require(script.Parent.Units)
local Aerial = require(script.Parent.Aerial)
local Strata = require(script.Parent.Strata)
local Shapes = require(script.Parent.Shapes)
local Ledges = require(script.Parent.Ledges)
local Structures = {}
Structures.__index = Structures
local Regalia = require(script.Parent.Regalia)

-- Use the same moisture field as WallMoss. The export samples a dry and
-- a wet colony for each piece, in local space so the clumps follow the
-- grade of the actual wall, even on a newly generated Endless section.
local function moss(p, wall)
	local along = p.z - (if wall then 12 else 0) + 0.37 * p.x
	local v = 0.5
	for _, t in Mesh.moss.terms do
		v += t[1] * math.sin(along * t[2] + (p.y + 6) * t[3] + t[4])
	end
	local q = table.clone(p)
	q.asset = p.asset .. "Moss" .. (if v >= (Mesh.moss.contrast[1] + Mesh.moss.contrast[2]) / 2 then "Wet" else "Dry")
	return q
end

local function place(self, p, cliff)
	local parent = Instance.new("Model")
	parent.Name = p.asset
	Mesh.kit(p, parent)
	if cliff then
		for _, part in parent:GetChildren() do
			Strata.fit(self.course, p, part)
		end
	elseif
		string.sub(p.asset, 1, 4) == "wall"
		or p.asset == "gate"
		or p.asset == "turretL"
		or p.asset == "turretLB"
	then
		local frame = CFrame.new(p.x, p.y, p.z) * CFrame.Angles(0, p.rotY, 0)
		self.regalia:mount(p, parent, frame)
	end
	return parent
end

-- Add small details in place. Replacing the complete rig here resets
-- the flags and can leave a gap while the new cluster is rendered.
local function dress(parent, p, course, cliff)
	if cliff then
		Ledges.place(parent, course, p)
		return
	end
	if p.asset == "gate" and course.hf.sun then
		local key = Mesh.sunlight.verges[tostring(math.round(p.z))]
		if key then Mesh.place(key, parent, CFrame.new(p.x, p.y, p.z)) end
	end
	local wall = string.sub(p.asset, 1, 4) == "wall"
	if p.asset == "wallC" then
		local grille = table.clone(p)
		grille.asset = "grille"
		Mesh.kit(grille, parent)
	end
	if (wall or string.sub(p.asset, 1, 6) == "turret") and not p.alabaster and not p.corner then
		Mesh.kit(moss(p, wall), parent)
	end
end

function Structures.new(parent, course)
	-- These facades face different directions. Prepare both before the first
	-- sprint instead of decoding the next gate as it crosses the draw range.
	Mesh.prepare("gateSun")
	Mesh.prepare("gateShade")
	return setmetatable(
		{
			parent = parent,
			course = course,
			visible = {},
			dressed = {},
			masonry = {},
			rings = {},
			regalia = Regalia.new(course),
		},
		Structures
	)
end

-- The dressed stone, hanging standards and original cliff faces remain
-- visible across the valley. Only the close ground cover, grilles and
-- shelves need the shorter draw range.
local vistas = {
	gate = true,
	wall = true,
	wallB = true,
	wallC = true,
	turretL = true,
	turretLB = true,
	turretS = true,
	aqueduct = true,
}

local function register(self, p, folder, cliff)
	local wall = p.asset:match("^wall")
	local arch = p.asset == "gate" or p.asset == "aqueduct" or p.asset == "ramp"
	if not (cliff or wall or arch or p.asset:match("^turret")) then return end
	local bay = { at = Vector3.new(p.x, p.y + 7, p.z - (if wall then 12 else 0)), cliff = cliff, arch = arch }
	if not cliff then
		-- A depth-tested fill adds distant sky to both opaque and PBR
		-- stone, without another copy of the high-detail arches.
		local veil = folder:FindFirstChild("Valley light")
		if not veil then
			veil = Instance.new("Highlight")
			veil.Name = "Valley light"
			veil.DepthMode = Enum.HighlightDepthMode.Occluded
			veil.OutlineTransparency = 1
			veil.FillTransparency = 1
			veil.Parent = folder
		end
		bay.veil = veil
	end
	for _, part in folder:GetChildren() do
		local skin = part:FindFirstChildOfClass("SurfaceAppearance")
		if not skin then continue end
		if cliff then
			if part.Name:match("^cliff") then
				bay.at = part.Position / Units.studs
			elseif skin.Name ~= "Shelf" then
				continue
			end
		end
		table.insert(bay, skin)
	end
	self.masonry[p] = bay
	self.airEye = nil
end

local function illuminate(self, eye, baseY)
	if self.airEye and (eye - self.airEye).Magnitude < 4 then return end
	self.airEye = eye
	for _, bay in self.masonry do
		local step = if bay.cliff then 16 else 8
		local distance = math.round((bay.at - eye).Magnitude / step) * step
		local altitude = math.round((eye.Y - baseY) / step)
		if bay.distance == distance and bay.altitude == altitude then continue end
		bay.distance, bay.altitude = distance, altitude
		if bay.cliff then
			local sky, stone = Aerial.basalt(distance, bay.at.Y - eye.Y)
			for _, skin in ipairs(bay) do
				if skin.Name == "Shelf" then
					skin.Color = sky
				else
					skin.Parent.Color = sky
					skin.Color = stone
				end
			end
		else
			local sky, transparency =
				Aerial.masonry(distance, bay.at.Y - baseY, eye.Y - baseY, bay.arch, self.course.kind == "endless")
			bay.veil.FillColor = sky
			bay.veil.FillTransparency = transparency
			if bay.arch then continue end
			local stone, cover = Aerial.rampart(distance, bay.at.Y - baseY)
			for _, skin in ipairs(bay) do
				skin.Color = if skin.Name == "Lichen" then cover else stone
			end
		end
	end
end

function Structures:build(point, streaming)
	local start = os.clock()
	local c = self.course
	local z = math.floor(point.Z / 20) * 20
	self.last = z
	local want = {}
	for _, p in c.placements do
		local cliff = string.sub(p.asset, 1, 5) == "cliff"
		local ahead = z - p.z
		if ahead > (if cliff then 2160 else 1200) or ahead < -178 then continue end
		if ahead > 450 and not cliff and not vistas[p.asset] then continue end
		want[p] = true
		local folder = self.visible[p]
		local near = ahead <= (if cliff then math.max(930, 798 * p.sy) else 450)
		if not folder or (near and not self.dressed[p]) then
			if streaming and os.clock() - start > 0.0015 then
				task.wait()
				start = os.clock()
			end
			if not self.parent.Parent then return end
			if not folder then folder = place(self, p, cliff) end
			if near then
				dress(folder, p, c, cliff)
				self.dressed[p] = true
			end
			if not self.parent.Parent then
				folder:Destroy()
				return
			end
			register(self, p, folder, cliff)
			if self.visible[p] then continue end
			self.visible[p] = folder
			-- Inserting a skinned bay into Roblox's default spatial FastCluster
			-- rebuilds every nearby cliff and wall (70–100 ms in the first
			-- valley). Give each streamed rig a separate cluster. Rendering
			-- only, with no state machine, joints, labels or character physics.
			if folder:FindFirstChildWhichIsA("Bone", true) then Mesh.isolate(folder) end
			folder.Parent = self.parent
		end
	end
	for p, folder in self.visible do
		if not want[p] then
			folder:Destroy()
			self.visible[p] = nil
			self.dressed[p] = nil
			self.masonry[p] = nil
		end
	end
	for _, r in c.rings do
		if math.abs(z - r.z) < 230 and not self.rings[r] then self.rings[r] = Shapes.ring(self.parent, r) end
	end
	for r, part in self.rings do
		if math.abs(z - r.z) > 270 then
			part:Destroy()
			self.rings[r] = nil
		end
	end
end

function Structures:update(point, rider, eye, time, baseY)
	if self.failure then error(self.failure) end
	Ledges.flow(time)
	self.regalia:update(time, eye)
	illuminate(self, eye, baseY)
	if not self.busy and (not self.last or math.abs(point.Z - self.last) > 22) then
		self.busy = true
		task.defer(function()
			local ok, err = xpcall(self.build, debug.traceback, self, point, true)
			self.busy = false
			if not ok then self.failure = err end
		end)
	end
	for r, part in self.rings do
		Shapes.wind(part, r, eye, time, rider.collectedRings:has(r))
	end
end

return Structures
