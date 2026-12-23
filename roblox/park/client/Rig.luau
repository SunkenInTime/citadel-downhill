-- One rider: the modelled bike, posed piece by piece, with the player's own avatar on it. Hands and feet are
-- held to the bars and pedals by IKControls, so any R15 body and outfit fits.
local Units = require(game:GetService("ReplicatedStorage").Park.Units)
local Meshes = require(script.Parent.Meshes)
local S = Units.studs
local Rig = {}
Rig.__index = Rig
local WHEEL, PIVOT = 0.36, 0.75
local axis = { front = Vector3.new(0, WHEEL, -0.58), rear = Vector3.new(0, WHEEL, 0.56), crank = Vector3.new(0, 0.36, 0.06),
	head = Vector3.new(0, 0.92, -0.42), seat = Vector3.new(0, 0.88, 0.3), bars = Vector3.new(0, 1.12, -0.36) }

function Rig.new(player)
	local self = setmetatable({ player = player, parts = {}, frames = {}, controls = {}, crank = 0 }, Rig)
	local model = Instance.new("Model")
	model.Name = player.Name .. "'s bike"
	self.model = model
	local color = Units.bikeColor(player.UserId)
	-- Each piece is modelled round the bike's own origin, or round its own axle.
	local function add(group, id, at, tint)
		local p = Meshes.clone(id, CFrame.identity, 1, tint)
		p.CastShadow = true
		p.Parent = model
		table.insert(self.parts, p)
		table.insert(self.frames, { group = group, cf = CFrame.new(at * S + Meshes.centers[id]) })
	end
	local zero = Vector3.zero
	add("frame", "BikeFrame", zero, color)
	add("frame", "BikeTrim", zero)
	add("fork", "BikeFork", zero)
	add("front", "BikeWheel", axis.front)
	add("rear", "BikeWheel", axis.rear)
	add("crank", "BikeCrank", axis.crank)
	self.holder = Instance.new("Part")
	self.holder.Name, self.holder.Anchored, self.holder.CanCollide, self.holder.CanQuery = "Hold", true, false, false
	self.holder.Transparency, self.holder.Size, self.holder.Parent = 1, Vector3.one * 0.2, model
	self.grips = {}
	for _, name in { "LeftHand", "RightHand", "LeftFoot", "RightFoot" } do
		local a = Instance.new("Attachment")
		a.Name, a.Parent = name, self.holder
		self.grips[name] = a
	end
	for _, name in { "PedalL", "PedalR" } do add(name, "BikePedal", zero) end
	local tag = Instance.new("BillboardGui")
	tag.Size, tag.StudsOffsetWorldSpace, tag.AlwaysOnTop, tag.MaxDistance = UDim2.fromOffset(200, 64), Vector3.new(0, 7.2, 0), false, 420
	tag.Adornee, tag.Parent = self.holder, model
	local label = Instance.new("TextLabel")
	label.Size, label.BackgroundTransparency, label.RichText, label.TextScaled = UDim2.fromScale(1, 1), 1, true, true
	label.FontFace, label.TextColor3 = Font.fromEnum(Enum.Font.FredokaOne), Color3.new(1, 1, 1)
	local edge = Instance.new("UIStroke")
	edge.Thickness, edge.Parent = 3, label
	label.Parent = tag
	local limit = Instance.new("UITextSizeConstraint")
	limit.MaxTextSize, limit.Parent = 24, label
	local me = player == game:GetService("Players").LocalPlayer
	function self.name()
		local n = self.character and self.character:GetAttribute("Chain") or 0
		local who = if me then "" else player.DisplayName
		label.Text = if n > 1 then `<font color="#FFD23C">x{n}</font>\n{who}` else who
	end
	self.name()
	model.Parent = workspace
	return self
end

function Rig:attach(character)
	self.character = character
	character:GetAttributeChangedSignal("Chain"):Connect(self.name)
	self.name()
	self.root = character:WaitForChild("HumanoidRootPart", 10)
	local humanoid = character:WaitForChild("Humanoid", 10)
	if not self.root or not humanoid then return end
	humanoid.PlatformStand = true
	-- How high the root stands over the feet, in metres: what the legs of this body can reach.
	self.stand = (humanoid.HipHeight + self.root.Size.Y / 2) / S
	for _, p in character:GetDescendants() do if p:IsA("BasePart") then p.CanCollide, p.CanQuery, p.CanTouch = false, false, false end end
	humanoid:WaitForChild("Animator", 10)
	for limb, chain in { LeftHand = "LeftUpperArm", RightHand = "RightUpperArm", LeftFoot = "LeftUpperLeg", RightFoot = "RightUpperLeg" } do
		local tip, start = character:WaitForChild(limb, 5), character:WaitForChild(chain, 5)
		if not tip or not start then continue end
		local ik = Instance.new("IKControl")
		ik.Name, ik.Type, ik.SmoothTime = limb, Enum.IKControlType.Position, 0
		ik.EndEffector, ik.ChainRoot, ik.Target = tip, start, self.grips[limb]
		-- Elbows down and out, knees forward: how anybody sits on a bike.
		local side, arm = if string.sub(limb, 1, 4) == "Left" then -1 else 1, string.find(limb, "Hand") ~= nil
		local pole = Instance.new("Attachment")
		pole.Name, pole.Position, pole.Parent = limb .. "Pole", (if arm then Vector3.new(side * 0.95, 0.55, 0.5) else Vector3.new(side * 0.5, 1.5, -1.6)) * S, self.holder
		ik.Pole = pole
		ik.Parent = humanoid
		self.controls[limb] = ik
	end
end

local function lift(f, k) return CFrame.new(f * S) * k * CFrame.new(-f * S) end

--- `s` is the physics' own snapshot, in metres and radians.
function Rig:pose(s, dt)
	local yaw = s.heading + s.trickYaw - s.whip * 0.6 + s.revertYaw - s.driftAngle - s.railYaw
	local ground = CFrame.new(Units.at(s.x, s.y, s.z)) * CFrame.Angles(0, yaw, 0)
	local base = ground * CFrame.Angles(0, 0, -s.lean) * lift(Vector3.new(0, PIVOT, 0), CFrame.Angles(s.pitch + s.trickPitch, 0, 0) * CFrame.Angles(0, 0, -s.trickRoll))
	self.crank += (s.pedal * math.clamp(s.speed, 3, 12) * 1.1) * dt
	local steer = CFrame.fromAxisAngle(Vector3.new(0, 0.95, 0.31).Unit, math.clamp(-s.steer * 0.35 - s.steerAngle * 0.5, -0.6, 0.6) + s.trickFork)
	local groups = {
		frame = lift(axis.head, CFrame.Angles(0, s.trickFrame, 0)),
		fork = lift(axis.head, steer),
		rear = lift(axis.head, CFrame.Angles(0, s.trickFrame, 0)) * lift(axis.rear, CFrame.Angles(-s.wheelSpin, 0, 0)),
		front = lift(axis.head, steer) * lift(axis.front, CFrame.Angles(-s.wheelSpin, 0, 0)),
	}
	groups.crank = groups.frame * lift(axis.crank, CFrame.Angles(-self.crank, 0, 0))
	local crouch = math.clamp(s.tuck, 0, 1)
	local air = s.air
	local feet = {}
	for side, name in { [-1] = "PedalL", [1] = "PedalR" } do
		local a = -self.crank + (if side == 1 then math.pi else 0)
		local at = axis.crank + Vector3.new(side * 0.24, math.sin(a) * 0.17, math.cos(a) * 0.17)
		groups[name] = CFrame.new(at * S)
		feet[side] = at
	end
	local cfs = table.create(#self.parts)
	for i, f in self.frames do
		cfs[i] = base * groups[f.group] * f.cf
	end
	workspace:BulkMoveTo(self.parts, cfs, Enum.BulkMoveMode.FireCFrameChanged)
	self.holder.CFrame = base
	local fork = groups.fork
	-- A tabletop, a barspin or a tailwhip takes hands or feet off the bike.
	self.grips.LeftHand.CFrame = CFrame.new((if s.trickHands > 0.4 then CFrame.new(Vector3.new(-0.75, 1.75, -0.1) * S) else fork * CFrame.new((axis.bars + Vector3.new(-0.36, 0.03, 0.02)) * S)).Position)
	self.grips.RightHand.CFrame = CFrame.new((if s.trickHands > 0.4 then CFrame.new(Vector3.new(0.75, 1.75, -0.1) * S) else fork * CFrame.new((axis.bars + Vector3.new(0.36, 0.03, 0.02)) * S)).Position)
	for side, name in { [-1] = "LeftFoot", [1] = "RightFoot" } do
		local on = feet[side] + Vector3.new(0, 0.1, 0.02)
		self.grips[name].CFrame = CFrame.new(on:Lerp(Vector3.new(side * 0.34, 0.75, 0.3), math.clamp(s.trickFeet, 0, 1)) * S)
	end
	if self.root then
		local low = crouch * 0.2 + math.clamp(s.squash or 0, -0.4, 1) * 0.12 - air * 0.06
		local bend = math.rad(-15 - crouch * 26 + s.brake * 10)
		self.root.CFrame = base * CFrame.new(Vector3.new(s.lean * 0.12, 0.3 + (self.stand or 0.94) * 0.9 - low, 0.1 + crouch * 0.16) * S) * CFrame.Angles(bend, 0, 0)
	end
end

function Rig:destroy()
	self.model:Destroy()
	for _, ik in self.controls do ik:Destroy() end
end

return Rig
