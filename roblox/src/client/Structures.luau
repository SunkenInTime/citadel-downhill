--!native
--!optimize 2
-- Kit placements are the same records the simulator indexes. Even in Endless
-- a new chunk gets its geometry from the live generator, never a second layout.
local Units = require(script.Parent.Units)
local Mesh = require(script.Parent.Mesh)
local Strata = require(script.Parent.Strata)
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
	local parent = Instance.new("Model")
	parent.Name = p.asset
	Mesh.kit(p, parent)
	local f = CFrame.new(p.x, p.y, p.z) * CFrame.Angles(0, p.rotY, 0)
	local wall = string.sub(p.asset, 1, 4) == "wall"
	if wall or p.asset == "gate" or p.asset == "turretL" or p.asset == "turretLB" then
		self.regalia:mount(p, parent, f)
	end
	if p.asset == "wallC" then
		local grille = table.clone(p)
		grille.asset = "grille"
		Mesh.kit(grille, parent)
	end
	if wall and not p.corner then
		vine = vine or hangingGarden()
		local moss = vine:Clone()
		moss.CFrame = Units.frame(
			f * CFrame.new(0, 12.7, 0) * CFrame.Angles(math.atan(p.shear), 0, 0) * CFrame.new(0, -12.7, 0)
		)
		moss.Parent = parent
	end
	return parent
end

function Structures.new(parent, course)
	-- These facades face different directions. Prepare both before the first
	-- sprint instead of decoding the next gate as it crosses the draw range.
	Mesh.prepare("gateSun")
	Mesh.prepare("gateShade")
	return setmetatable(
		{ parent = parent, course = course, visible = {}, distant = {}, rings = {}, regalia = Regalia.new(course) },
		Structures
	)
end

-- Continue the walls across the valley behind the active course. These
-- are the same bays and towers at skyline detail, without the moving cloth
-- or climbing plants. Their near replacements are ready before the swap.
local vistas =
	{ gate = true, wall = true, wallB = true, wallC = true, turretL = true, turretLB = true, turretS = true, aqueduct = true }
local function panorama(p, cliff)
	local out = Instance.new("Model")
	out.Name = "Distant " .. p.asset
	local frame = CFrame.new(p.x, p.y, p.z) * CFrame.Angles(0, p.rotY, 0)
	if not cliff then
		frame *= CFrame.Angles(math.atan(p.shear), 0, 0)
	end
	Mesh.place("vista_" .. p.asset, out, frame, Vector3.new(p.sx, p.sy, p.sz))
	return out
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
		local distant = if cliff then ahead > math.max(930, 798 * p.sy) and p.asset ~= "cliff" else ahead > 365
		if distant and not cliff and not vistas[p.asset] then continue end
		want[p] = true
		local wasDistant = self.distant[p] or false
		if not self.visible[p] or wasDistant ~= distant then
			if streaming and os.clock() - start > 0.0015 then
				task.wait()
				start = os.clock()
			end
			if not self.parent.Parent then return end
			local folder = if distant then panorama(p, cliff) else place(self, p)
			if cliff then
				-- A cliff only needs its course-specific shape once. The
				-- whole visible corridor fits inside the sky in studs.
				for _, part in folder:GetChildren() do
					Strata.fit(c, p, part)
				end
				if not distant then Ledges.place(folder, c, p) end
			end
			if not self.parent.Parent then
				folder:Destroy()
				return
			end
			if self.visible[p] then self.visible[p]:Destroy() end
			self.distant[p] = distant
			self.visible[p] = folder
			-- Inserting a skinned bay into Roblox's default spatial FastCluster
			-- rebuilds every nearby cliff and wall (70–100 ms in the first
			-- valley). Give each streamed rig a separate cluster. Rendering
			-- only, with no state machine, joints, labels or character physics.
			if folder:FindFirstChildWhichIsA("Bone", true) then
				local rig = Instance.new("Humanoid")
				rig.EvaluateStateMachine = false
				rig.RequiresNeck = false
				rig.BreakJointsOnDeath = false
				rig.DisplayDistanceType = Enum.HumanoidDisplayDistanceType.None
				rig.Parent = folder
			end
			folder.Parent = self.parent
		end
	end
	for p, folder in self.visible do
		if not want[p] then
			folder:Destroy()
			self.visible[p] = nil
			self.distant[p] = nil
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

function Structures:update(point, rider, eye, time)
	if self.failure then error(self.failure) end
	Ledges.flow(time)
	self.regalia:update(time, eye)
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
