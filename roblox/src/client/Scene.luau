local Mesh = require(script.Parent.Mesh)
local Units = require(script.Parent.Units)
local Lighting = game:GetService("Lighting")
local Horizon = require(script.Parent.Horizon)
local Terrain = require(script.Parent.Terrain)
local TileGrid = require(script.Parent.TileGrid)
local Basin = require(script.Parent.Basin)
local Meadow = require(script.Parent.Meadow)
local CloudShade = require(script.Parent.CloudShade)
local Structures = require(script.Parent.Structures)
local Whitebox = require(script.Parent.Whitebox)
local Rider = require(script.Parent.Rider)
local Flocks = require(script.Parent.Flocks)
local Shadow = require(script.Parent.Shadow)
local Spray = require(script.Parent.Spray)
local Scene = {}
Scene.__index = Scene

local function folder(name, parent)
	local group = Instance.new("Folder")
	group.Name, group.Parent = name, parent
	return group
end

function Scene.new()
	Mesh.preloadScenery()
	-- The maps and palette are already display-referred. A filmic shoulder
	-- here turns the yard paper grey and strips contrast from blue shadows.
	local grade = Instance.new("ColorGradingEffect")
	grade.TonemapperPreset = Enum.TonemapperPreset.Retro
	grade.Parent = Lighting
	local colour = Instance.new("ColorCorrectionEffect")
	colour.Name = "Valley colour"
	colour.Saturation = 0.03
	colour.Parent = Lighting
	local bloom = Instance.new("BloomEffect")
	bloom.Name = "Sun bloom"
	bloom.Intensity, bloom.Size, bloom.Threshold = 0.133, 16, 0.866
	bloom.Parent = Lighting
	local lens = Instance.new("DepthOfFieldEffect")
	lens.Name = "Chase focus"
	lens.FarIntensity = 0.014
	lens.Enabled = false
	lens.Parent = Lighting
	return setmetatable(
		{ colour = colour, bloom = bloom, lens = lens, root = folder("Citadel Downhill", workspace), skies = {} },
		Scene
	)
end

local function setSky(self, practice)
	local layer = self.skies[practice]
	if self.sky and self.sky ~= layer then
		self.sky.parent.Parent = nil
		self.sky.sky.Parent = nil
	end
	if not layer then
		layer = Horizon.new(folder(if practice then "Studio" else "Valley"), practice)
		self.skies[practice] = layer
	end
	layer.parent.Parent = self.root
	self.sky = layer
	layer.sky.Parent = Lighting
	-- The web sun is 28 degrees above the cliff. Roblox's solar path also
	-- depends on latitude. These angles reproduce SUN_DIR in world space.
	Lighting.GeographicLatitude = 46.48938
	Lighting.ClockTime = 8.05011
	Lighting.GlobalShadows = true
	Lighting.ShadowSoftness = 0.32
	Lighting.Brightness = if practice then 0.92 else 1.66
	Lighting.Ambient = if practice then Color3.fromRGB(202, 213, 237) else Color3.fromRGB(164, 174, 196)
	Lighting.OutdoorAmbient = if practice then Color3.fromRGB(222, 230, 247) else Color3.fromRGB(191, 197, 214)
	Lighting.EnvironmentDiffuseScale = if practice then 0.06 else 0.088
	-- The grass and the solid ground cover the same grazing angles.
	-- Keep their combined sky reflection below the pigment of the shade.
	Lighting.EnvironmentSpecularScale = if practice then 0.15 else 0.072
	self.colour.Enabled = not practice
	self.bloom.Enabled = not practice
	Lighting.ExposureCompensation = if practice then -0.04 else -0.05
	-- Aerial and the alpine maps supply their own height fog. A second
	-- dense fog pass here turns the high cobalt shadows lavender.
	Lighting.FogColor = Color3.fromHex(if practice then "DDEAFA" else "BDC9FF")
	Lighting.FogStart = (if practice then 43 else 156) * Units.studs
	Lighting.FogEnd = (if practice then 145 else 154000) * Units.studs
end

-- Mesh conversion yields while Roblox freezes each piece. Keep the sky,
-- terrain and structure builders running independently during those waits.
-- Their geometry is independent. Finish before exposing the course, even
-- if one builder fails, so an old task can never write into the next scene.
local function prepare(jobs, progress)
	local finished, failure = 0, nil
	local function build(job)
		local ok, err = xpcall(job[2], debug.traceback)
		if not ok then
			failure = failure or err
		end
		job.done = true
		finished += 1
	end
	for _, job in jobs do
		task.defer(build, job)
	end
	local reported = -1
	while finished < #jobs do
		if finished ~= reported then
			reported = finished
			for _, job in jobs do
				if not job.done then
					progress(0.2 + 0.7 * finished / #jobs, job[1])
					break
				end
			end
		end
		task.wait()
	end
	if failure then
		error(failure)
	end
end

-- Studio binds skinned parts and uploads large clusters over several
-- renders after parenting. Keep the loading cover until the submitted
-- geometry settles. Bound the wait for a minimized or throttled window.
local function settle(firstLoad)
	local stats = game:GetService("Stats")
	local render = game:GetService("RunService").PreRender
	local last, stable, started = 0, 0, os.clock()
	local minimum = if firstLoad then 0.73 else 0.16
	local frames = if firstLoad then 14 else 8
	for frame = 1, 240 do
		render:Wait()
		local count = stats.SceneTriangleCount
		stable = if count > 0 and math.abs(last - count) < 512 then stable + 1 else 0
		local elapsed = os.clock() - started
		if (stable >= 6 and frame >= frames and elapsed >= minimum) or elapsed > 3 then
			return
		end
		last = count
	end
end

-- A reset normally shares the visible course, even in a new practice spot.
function Scene:load(run, progress)
	local view, c, s = workspace.CurrentCamera, run.course, run.s
	local practice = run.mode == "park"
	local point = Vector3.new(s.x, s.y, s.z)
	run:camera(view, 1 / 60)
	local changed = self.course ~= c
	if changed then
		if self.nextGround then
			self.nextGround.parent:Destroy()
			self.nextGround = nil
		end
		if self.clouds then
			self.clouds:clear()
		end
		if self.meadow then
			self.meadow:destroy()
		end
		if self.world then
			self.world:Destroy()
		end
		if self.ground and self.ground.yard ~= practice then TileGrid.clear() end
		self.world = folder("Course", self.root)
		self.ground = Terrain.new(folder("Slopes", self.world), c, practice)
		self.meadow, self.structures, self.blocks = nil, nil, nil
		if self.shadow then
			self.shadow:destroy()
		end
		self.shadow = Shadow.new(self.root, practice)
		self.course = c
	elseif self.nextGround and run.mode ~= "title" then
		self.ground.parent:Destroy()
		self.ground = self.nextGround
		self.nextGround = nil
		self.ground.parent.Parent = self.world
	end
	local kit
	prepare({
		{
			"Fitting the bike",
			function()
				if not self.rider then
					kit = Rider.fit(self.root, point)
				end
			end,
		},
		{
			if practice then "Laying out the grid" else "Raising the citadel",
			function()
				setSky(self, practice)
				self.sky:update(
					view.CFrame.Position / Units.studs,
					if run.mode == "title" then run.t else s.runTime,
					c,
					run.citadel
				)
			end,
		},
		{
			"Carving the lower valley",
			function()
				if changed and not practice then
					Basin.place(self.world, c)
				end
			end,
		},
		{
			if practice then "Setting the slopes" else "Shaping the valley",
			function()
				self.ground.titleOnly = run.mode == "title"
				self.ground:plan(point)
				self.ground:fill(if c.kind == "descent" and run.mode ~= "title" then point.Z + 35 else nil)
			end,
		},
		{
			if practice then "Placing obstacles" else "Building the walls",
			function()
				if practice then
					if not self.blocks then
						self.blocks = Whitebox.new(self.world, c, if run.route == "yard" then run.grid.spots else {})
					end
					while self.blocks.busy do
						task.wait()
					end
					self.blocks:load(point.Z)
				else
					self.structures = self.structures or Structures.new(self.world, c)
					while self.structures.busy do
						task.wait()
					end
					self.structures:build(point)
					self.flocks = self.flocks or Flocks.new(self.root)
					self.flocks:reset(c, run.citadel)
				end
			end,
		},
		{
			"Growing the meadow",
			function()
				if practice then
					return
				end
				self.grass = self.grass or Meadow.pool(self.root)
				self.meadow = self.meadow or Meadow.new(self.world, c, self.grass)
				self.meadow:update(Units.metres(view.CFrame), s, run.t)
			end,
		},
	}, progress)
	if self.flocks then
		self.flocks.root.Parent = if practice then nil else self.root
	end
	Mesh.reserveForRide()
	-- The weave, gloss and thread normals stay live. Allocate them after
	-- the six sky faces and mountain pigments have left editable memory.
	local firstLoad = self.rider == nil
	self.rider = self.rider or Rider.new(self.root, false, false, kit)
	self.spray = self.spray or Spray.new(self.root)
	if not practice and self.clouds == nil then
		self.clouds = CloudShade.new() or false
	end
	if run.ghost and not self.ghost then
		self.ghost = Rider.new(nil, true, true)
	end
	progress(0.94, if practice then "Checking the line" else "Lighting the valley")
	self:draw(run, 1 / 60, view, false)
	settle(firstLoad)
	progress(1, "")
	-- The title camera is more than two kilometres from the start. Use
	-- idle title frames to stream the opening under a detached parent.
	if run.mode == "title" and not self.nextGround then
		local start = c.start
		self.nextGround = Terrain.new(folder("Slopes", Instance.new("Folder")), c, false)
		self.nextGround:update(Vector3.new(start.x, c:heightAt(start.x, start.z, 1e9), start.z))
	end
end

function Scene:draw(run, delta, view, showGhost)
	local sample = run.draw
	local point = Vector3.new(sample.x, sample.y, sample.z)
	local eye = view.CFrame.Position / Units.studs
	self.sky:update(eye, if run.mode == "title" then run.t else run.s.runTime, run.course, run.citadel)
	-- Keep the rider, landing and horizon sharp. Only the grass crossing
	-- the bottom of the frame softens at speed.
	local lens = self.lens
	lens.Enabled = not self.blocks
	if lens.Enabled then
		local distance = (eye - point).Magnitude
		lens.FocusDistance = distance * Units.studs
		-- At this scale the near blur transition alone is wider
		-- than the bike. Reserve that margin in render units.
		lens.InFocusRadius = if run.mode == "title" then 8 else 0.385 + distance * 0.155 * Units.studs
		lens.NearIntensity = if run.mode == "title" then 0 else math.clamp((sample.speed - 3) / 74, 0, 0.36)
	end
	self.ground:update(point)
	if self.blocks then
		self.blocks:update(run.s.runTime, sample.z)
	else
		if self.clouds then
			self.clouds:update(self.ground, point, view.CFrame.LookVector, run.t, run.snap)
		end
		self.meadow:update(Units.metres(view.CFrame), run.s, run.t, sample, run.snap)
		self.structures:update(point, run.s, eye, run.t, self.sky.origin.Y)
		if run.snap then
			self.flocks.flock:reset()
		end
		self.flocks:update(view, run, delta)
	end
	local cape = self.rider.cape
	cape.surface = run.course:heightAt(sample.x, sample.z, sample.y + 1)
	cape.clock = run.t
	cape.drive.glide = if run.s.gliding then 1 else 0
	cape.drive.still = if run.s.stillness > 0 then 1 else 0
	cape.drive.updraft = if run.course:updraftAt(sample.x, sample.y, sample.z) then 1 else 0
	cape.drive.chargeLeft = run.s.glideCharge / (1.6 + 0.2 * run.s.tier)
	self.rider:shade(Shadow.occlusion(run.course.hf, sample, run.s.shadowed), delta, run.snap)
	self.rider:update(sample, delta, run.snap)
	self.shadow:update(run.course, self.rider, sample, self.meadow)
	self.spray:update(run, view, delta, self.rider)
	if self.ghost then
		local pose = showGhost and run:ghostPose()
		if pose then
			local missing = self.ghost.model.Parent == nil
			self.ghost.model.Parent = self.root
			self.ghost:update(pose, delta, missing or run.snap)
		else
			self.ghost.model.Parent = nil
		end
	end
	run.snap = false
end

return Scene
