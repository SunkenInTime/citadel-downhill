local Lighting = game:GetService("Lighting")
local Horizon = require(script.Parent.Horizon)
local Terrain = require(script.Parent.Terrain)
local Basin = require(script.Parent.Basin)
local Meadow = require(script.Parent.Meadow)
local Structures = require(script.Parent.Structures)
local Whitebox = require(script.Parent.Whitebox)
local Rider = require(script.Parent.Rider)
local Flocks = require(script.Parent.Flocks)
local Shadow = require(script.Parent.Shadow)
local Spray = require(script.Parent.Spray)
local Scene = {}
Scene.__index = Scene

local function folder(name,parent)
	local group = Instance.new("Folder")
	group.Name,group.Parent=name,parent
	return group
end

function Scene.new()
	-- The maps and palette are already display-referred. A filmic shoulder
	-- here turns the yard paper grey and strips contrast from blue shadows.
	local grade=Instance.new("ColorGradingEffect")
	grade.TonemapperPreset=Enum.TonemapperPreset.Retro
	grade.Parent=Lighting
	local bloom=Instance.new("BloomEffect")
	bloom.Name="Sun bloom"
	bloom.Intensity,bloom.Size,bloom.Threshold=0.18,16,0.82
	bloom.Parent=Lighting
	local lens=Instance.new("DepthOfFieldEffect")
	lens.Name="Chase focus"
	lens.FarIntensity=0.012
	lens.Enabled=false
	lens.Parent=Lighting
	return setmetatable({bloom=bloom,lens=lens,root=folder("Citadel Downhill",workspace),skies={}},Scene)
end

local function setSky(self,practice)
	local layer = self.skies[practice]
	if self.sky then self.sky.parent.Parent=nil end
	if not layer then
		layer=Horizon.new(folder(if practice then "Studio" else "Valley"),practice)
		self.skies[practice]=layer
	end
	layer.parent.Parent=self.root
	self.sky=layer
	self.bloom.Enabled=not practice
	Lighting.ExposureCompensation=if practice then -0.04 else -0.05
	Lighting.FogColor=Color3.fromHex("DDEAFA")
	Lighting.FogStart=if practice then 43 else 5000
	Lighting.FogEnd=if practice then 145 else 100000
end

-- All yielding content creation happens outside the render callback. A reset
-- normally shares the visible course, even if the rider changes practice spots.
function Scene:load(run,progress)
	local view,c,s = workspace.CurrentCamera,run.course,run.s
	local practice=run.mode=="park"
	local point=Vector3.new(s.x,s.y,s.z)
	run:camera(view,1/60)
	progress(0.2,if practice then "Laying out the grid" else "Raising the citadel")
	setSky(self,practice)
	self.sky:update(view.CFrame.Position,if run.mode=="title" then run.t else run.s.runTime,c,run.citadel)
	if self.course~=c then
		if self.world then self.world:Destroy() end
		self.world=folder("Course",self.root)
		self.ground=Terrain.new(self.world,c,practice)
		self.basin=if practice then nil else Basin.new(self.world,c)
		self.meadow,self.structures,self.blocks=nil,nil,nil
		if self.shadow then self.shadow:destroy() end
		self.shadow=Shadow.new(self.root,practice)
		self.course=c
	end
	progress(0.42,if practice then "Setting the slopes" else "Shaping the valley")
	self.ground:plan(point)
	while self.ground.busy do task.wait() end
	self.ground:fill()
	progress(0.66,if practice then "Placing obstacles" else "Building the walls")
	if practice then
		if not self.blocks then
			self.blocks=Whitebox.new(self.world,c,if run.route=="yard" then run.grid.spots else {})
		end
		while self.blocks.busy do task.wait() end
		self.blocks:load(point.Z)
	else
		self.structures=self.structures or Structures.new(self.world,c)
		while self.structures.busy do task.wait() end
		self.structures:build(point)
		self.flocks=self.flocks or Flocks.new(self.root)
		self.flocks:reset(c,run.citadel)
		progress(0.81,"Growing the meadow")
		self.meadow=self.meadow or Meadow.new(self.world,c)
		self.meadow:update(view.CFrame,s,run.t)
	end
	if self.flocks then self.flocks.part.Parent=if practice then nil else self.root end
	progress(0.9,"Fitting the bike")
	self.rider=self.rider or Rider.new(self.root)
	self.spray=self.spray or Spray.new(self.root)
	if run.ghost and not self.ghost then self.ghost=Rider.new(nil,true,true) end
	self:draw(run,1/60,view,false)
	progress(1,"")
end

function Scene:draw(run,delta,view,showGhost)
	local sample=run.draw
	local point=Vector3.new(sample.x,sample.y,sample.z)
	local eye=view.CFrame.Position
	self.sky:update(eye,if run.mode=="title" then run.t else run.s.runTime,run.course,run.citadel)
	-- Keep the rider, landing and horizon sharp. Only the grass crossing
	-- the bottom of the frame softens at speed.
	local lens = self.lens
	lens.Enabled = not self.blocks and run.mode~="title"
	if lens.Enabled then
		local distance=(eye-point).Magnitude
		lens.FocusDistance=distance
		lens.InFocusRadius=math.max(1.08,distance*0.18)
		lens.NearIntensity=math.clamp((sample.speed-3)/50,0,0.46)
	end
	self.ground:update(point)
	if self.blocks then
		self.blocks:update(run.s.runTime,sample.z)
	else
		if self.basin then self.basin:draw(eye) end
		self.ground:horizon(eye)
		self.meadow:update(view.CFrame,run.s,run.t)
		self.structures:update(point,run.s,eye,run.t)
		if run.snap then self.flocks.flock:reset() end
		self.flocks:update(view,run,delta)
	end
	local cape = self.rider.cape
	cape.surface=run.course:heightAt(sample.x,sample.z,sample.y+1)
	cape.drive.still=if run.s.stillness>0 then 1 else 0
	cape.drive.updraft=if run.course:updraftAt(sample.x,sample.y,sample.z) then 1 else 0
	cape.drive.chargeLeft=run.s.glideCharge/(1.6+0.2*run.s.tier)
	self.rider:update(sample,delta,run.snap)
	self.shadow:update(run.course,self.rider,sample,run.snap)
	self.spray:update(run,view,delta)
	if self.ghost then
		local pose = showGhost and run:ghostPose()
		if pose then
			local missing = self.ghost.model.Parent==nil
			self.ghost.model.Parent=self.root
			self.ghost:update(pose,delta,missing or run.snap)
		else self.ghost.model.Parent=nil end
	end
	run.snap=false
end

return Scene
