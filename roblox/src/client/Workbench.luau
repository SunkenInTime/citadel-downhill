local Units = require(script.Parent.Units)
local E = game:GetService("ReplicatedStorage").Engine
local yard = require(E.world.course.yard)
local solver = require(E.sim.testRide)
local Terrain = require(script.Parent.Terrain)
local Whitebox = require(script.Parent.Whitebox)
local Shapes = require(script.Parent.Shapes)
local UI = require(script.Parent.UI)
local Workbench = {}
Workbench.__index = Workbench

local function marks(parent, samples, spot, finish, color, lift)
	local last = math.huge
	for _, p in samples do
		if p.z < finish - 5 or p.z > spot.z + spot.approach + 1 or not yard:inLane(spot, p.x) then break end
		if last - p.z < 1.25 then continue end
		last = p.z
		Shapes.box(
			parent,
			"Track",
			CFrame.new(p.x, p.y + lift, p.z) * CFrame.Angles(0, p.h or p.heading, 0),
			Vector3.new(0.43, 0.4, 0.59),
			color
		)
	end
end

function Workbench.new(root, x, y, w, h)
	local frame = Instance.new("ViewportFrame")
	frame.Size, frame.Position = UDim2.fromOffset(w, h), UDim2.fromOffset(x, y)
	frame.BackgroundColor3 = Color3.fromHex("E9F1FB")
	frame.Ambient, frame.LightColor = UI.white, Color3.new(0, 0, 0)
	frame.BorderSizePixel, frame.Parent = 0, root
	local camera = Instance.new("Camera")
	camera.Parent, frame.CurrentCamera = frame, camera
	return setmetatable({ frame = frame, camera = camera, aspect = w / h, version = 0 }, Workbench)
end

function Workbench:refresh(run, index, plot, speed, label)
	self.version += 1
	local version = self.version
	local layout = table.clone(run.layout)
	layout[index + 1] = table.clone(plot)
	local last = run.attempts[index]
	self.pending = function()
		local test = yard:buildYard(layout, index)
		local course, spot = test.course, test.spots[1]
		local trace = solver:testRide(test, speed, run.pure)
		local samples = trace.path.samples
		-- A straight run latches onto these rails. Its only flight starts
		-- at the exit, unless another obstacle launches the bike first.
		local rail = spot.piece == "rail" or spot.piece == "twin" or spot.piece == "curve"
		local note = ""
		if trace.jump > 3 then
			local distance = if rail and not plot.extra then " · %.1f m off rail" else " · %.1f m jump"
			note = string.format(distance, trace.jump)
		end
		if label.Parent then
			label.Text = "Pedal straight" .. note .. (if last then "     •  Last ride in blue" else "")
		end
		local start = course.start
		local finish = math.min(
			samples[#samples].z,
			spot["end"],
			if last then math.max(last[#last].z, start.z - 95) else start.z
		)
		for _, target in spot.targets do
			finish = math.min(finish, target.z)
		end
		local span = start.z - finish
		local wall = spot.piece == "wall"
		local focus =
			Vector3.new(if wall then (start.x + course:wallX(spot.z)) / 2 else start.x, 1, (start.z + finish) / 2)
		local axis = Vector3.new(if wall then -70 else 70, 51, 40).Unit
		local fit = 1.12 * math.max((span * 0.9 + 15) / self.aspect, span * 0.3 + 19)
		local camera = CFrame.lookAt(focus + axis * fit * 4.5, focus)
		local model = Instance.new("Model")
		local staging = Instance.new("Folder")
		model.Parent = staging
		local blocks = Whitebox.new(model, course, test.spots, true)
		blocks:load(focus.Z)
		blocks:update(0, focus.Z)
		if version == self.version and self.frame.Parent then Terrain.preview(model, course) end
		if version ~= self.version or not self.frame.Parent then
			staging:Destroy()
			return
		end
		marks(model, samples, spot, finish, Color3.fromHex("EC573E"), 0.38)
		if last then marks(model, last, spot, finish, UI.blue, 0.71) end
		self.camera.FieldOfView = math.deg(2 * math.atan(1 / 9))
		self.camera.CFrame = Units.frame(camera)
		if self.model then self.model:Destroy() end
		self.model = model
		model.Parent = self.frame
		staging:Destroy()
	end
	-- Coalesce rapid adjustments. Never race two mesh builds or leave a
	-- stale trajectory on screen after scrolling through the palette.
	if self.busy then return end
	self.busy = true
	task.spawn(function()
		while self.pending and self.frame.Parent do
			local build = self.pending
			self.pending = nil
			build()
		end
		self.busy = false
	end)
end

return Workbench
