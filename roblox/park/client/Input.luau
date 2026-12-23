-- Keyboard, gamepad and touch through the Input Action System, turned into the frame the physics reads.
-- Deadzones, curves, the weight stick and the thumb stick all follow the web game's Input.
local Input = {}
Input.__index = Input
local K = Enum.KeyCode
local config = require(game:GetService("ReplicatedStorage").Engine.config.controls)
local PAD, TOUCH = config.PAD, config.TOUCH
local buttons = {
	-- action = { keys, touch label, touch position }
	-- (no label: the thumb stick does these on a phone)
	up = { { K.W, K.Up } }, down = { { K.S, K.Down } }, left = { { K.A, K.Left } }, right = { { K.D, K.Right } },
	light = { { K.Space, K.ButtonA }, "HOP", UDim2.new(1, -96, 1, -96), 118 },
	heavy = { { K.LeftShift, K.RightShift, K.ButtonB, K.ButtonL1 }, "DIVE", UDim2.new(1, -226, 1, -72), 92 },
	trick = { { K.J, K.E, K.MouseLeftButton, K.ButtonX }, "TRICK", UDim2.new(1, -76, 1, -226), 92 },
	style = { { K.K, K.F, K.MouseRightButton, K.ButtonY }, "FLIP", UDim2.new(1, -190, 1, -196), 92 },
	reset = { { K.R, K.ButtonSelect }, "BACK", UDim2.new(0, 62, 0, 138), 60 },
}

function Input.new(gui)
	local self = setmetatable({ held = {}, pressed = {}, released = {}, fresh = {}, thumb = Vector2.zero, loaded = -math.huge, flick = false }, Input)
	local context = Instance.new("InputContext")
	context.Name, context.Priority, context.Sink = "Riding", 2000, true
	local touch = Instance.new("Frame")
	touch.Name, touch.Size, touch.BackgroundTransparency = "Touch", UDim2.fromScale(1, 1), 1
	touch.Parent = gui
	for name, spec in buttons do
		local action = Instance.new("InputAction")
		action.Name, action.Type = name, Enum.InputActionType.Bool
		for _, key in spec[1] do
			local bind = Instance.new("InputBinding")
			bind.KeyCode, bind.Parent = key, action
		end
		action.Pressed:Connect(function() self.held[name], self.pressed[name], self.fresh[name] = true, true, true end)
		action.Released:Connect(function() self.held[name], self.released[name] = nil, true end)
		action.Parent = context
		if not spec[2] then continue end
		local b = Instance.new("TextButton")
		b.Name, b.Text, b.AnchorPoint = name, spec[2], Vector2.new(0.5, 0.5)
		b.Position, b.Size = spec[3], UDim2.fromOffset(spec[4], spec[4])
		b.FontFace, b.TextScaled = Font.fromEnum(Enum.Font.FredokaOne), true
		b.TextColor3, b.BackgroundColor3, b.BackgroundTransparency = Color3.new(1, 1, 1), Color3.fromRGB(30, 40, 70), 0.35
		b.AutoButtonColor = false
		local pad = Instance.new("UIPadding")
		pad.PaddingLeft, pad.PaddingRight, pad.PaddingTop, pad.PaddingBottom = UDim.new(0.16, 0), UDim.new(0.16, 0), UDim.new(0.24, 0), UDim.new(0.24, 0)
		pad.Parent = b
		local round = Instance.new("UICorner")
		round.CornerRadius, round.Parent = UDim.new(1, 0), b
		b.Parent = touch
		local tap = Instance.new("InputBinding")
		tap.UIButton, tap.Parent = b, action
	end
	local function analog(name, kind, key)
		local action = Instance.new("InputAction")
		action.Name, action.Type = name, kind
		local bind = Instance.new("InputBinding")
		bind.KeyCode, bind.Parent = key, action
		action.Parent = context
		return action
	end
	self.stick = analog("stick", Enum.InputActionType.Direction2D, K.Thumbstick1)
	self.weight = analog("weight", Enum.InputActionType.Direction2D, K.Thumbstick2)
	self.gas = analog("gas", Enum.InputActionType.Direction1D, K.ButtonR2)
	self.stop = analog("stop", Enum.InputActionType.Direction1D, K.ButtonL2)
	context.Parent = script
	local UIS = game:GetService("UserInputService")
	self:thumbStick(touch, UIS)
	local function show() touch.Visible = UIS.PreferredInput == Enum.PreferredInput.Touch end
	UIS:GetPropertyChangedSignal("PreferredInput"):Connect(show)
	show()
	return self
end

--- A floating stick on the left half: up pedals, down brakes, sideways steers, all analog. It appears under
--- the thumb and follows one that drags past its rim.
function Input:thumbStick(parent, UIS)
	local pad = Instance.new("Frame")
	pad.Name, pad.Size, pad.BackgroundTransparency, pad.Active, pad.ZIndex, pad.Parent = "Stick", UDim2.fromScale(0.48, 1), 1, true, 0, parent
	local function disc(color, clear)
		local f = Instance.new("Frame")
		f.AnchorPoint, f.BackgroundColor3, f.BackgroundTransparency = Vector2.new(0.5, 0.5), color, clear
		local round, edge = Instance.new("UICorner"), Instance.new("UIStroke")
		round.CornerRadius, round.Parent = UDim.new(1, 0), f
		edge.Color, edge.Thickness, edge.Transparency, edge.Parent = Color3.fromRGB(42, 39, 68), 3, 0.35, f
		f.Parent = pad
		return f
	end
	local R = TOUCH.radius
	local ring, knob = disc(Color3.fromRGB(30, 40, 70), 0.65), disc(Color3.new(1, 1, 1), 0.2)
	local rest, center, finger = UDim2.new(0, 130, 1, -120), nil, nil
	-- Thumbs and their travel are in pixels; the HUD is scaled to the screen.
	local hud = parent:FindFirstAncestorWhichIsA("ScreenGui"):FindFirstChildWhichIsA("UIScale")
	local function fit()
		ring.Size, knob.Size = UDim2.fromOffset(R * 2 / hud.Scale, R * 2 / hud.Scale), UDim2.fromOffset(R / hud.Scale, R / hud.Scale)
	end
	hud:GetPropertyChangedSignal("Scale"):Connect(fit)
	fit()
	local function put(at, by)
		local scale = hud.Scale
		local o = pad.AbsolutePosition
		ring.Position = UDim2.fromOffset((at.X - o.X) / scale, (at.Y - o.Y) / scale)
		knob.Position = ring.Position + UDim2.fromOffset(by.X / scale, by.Y / scale)
	end
	local function drop() center, finger, self.thumb, ring.Position, knob.Position = nil, nil, Vector2.zero, rest, rest end
	drop()
	pad.InputBegan:Connect(function(i)
		if finger or i.UserInputType ~= Enum.UserInputType.Touch then return end
		finger, center = i, Vector2.new(i.Position.X, i.Position.Y)
		put(center, Vector2.zero)
	end)
	UIS.InputChanged:Connect(function(i)
		if i ~= finger then return end
		local at = Vector2.new(i.Position.X, i.Position.Y)
		local by = at - center
		if by.Magnitude > R then center = at - by.Unit * R; by = by.Unit * R end
		self.thumb = by / R
		put(center, by)
	end)
	UIS.InputEnded:Connect(function(i) if i == finger then drop() end end)
	UIS.WindowFocusReleased:Connect(drop)
end

--- Presses since the last frame, for anything that looks after the physics has had its pick of `pressed`.
function Input:hit(name) return self.fresh[name] == true end
function Input:settle() table.clear(self.fresh) end
function Input:take(name)
	local was = self.pressed[name]
	self.pressed[name] = nil
	return was
end

local function ramp(v, from, full) return math.clamp((v - from) / (full - from), 0, 1) end
local function axis(v) return math.sign(v) * ramp(math.abs(v), PAD.deadzone, 1) end
local function curve(v) return math.sign(v) * math.abs(v) ^ PAD.steerCurve end

function Input:sample(out)
	local h, p, r = self.held, self.pressed, self.released
	-- The right stick is the rider's weight: pulled down it crouches, flicked up out of that it hops.
	local weight, now = self.weight:GetState(), os.clock()
	if self.flick then self.flick, r.light = false, true
	elseif -weight.Y > PAD.weightDown then self.loaded = now
	elseif weight.Y > PAD.weightUp and now - self.loaded < PAD.flickWindow / 1000 then self.loaded, self.flick, p.light = -math.huge, true, true end
	local steer = (if h.right then 1 else 0) - (if h.left then 1 else 0)
	local up, down = if h.up then 1 else 0, if h.down then 1 else 0
	local pitch = down - up
	local stick = self.stick:GetState()
	local sx, sy = axis(stick.X), axis(stick.Y)
	if sx ~= 0 then steer = curve(sx) end
	if sy ~= 0 then pitch = -sy end
	up, down = math.max(up, ramp(self.gas:GetState(), PAD.triggerDeadzone, 1)), math.max(down, ramp(self.stop:GetState(), PAD.triggerDeadzone, 1))
	local heavy = if h.heavy or -weight.Y > PAD.weightDown or self.flick or now - self.loaded < PAD.flickWindow * 0.0006 then 1 else 0
	local thumb = self.thumb
	if thumb.Magnitude > TOUCH.deadzone then
		local v = thumb.Unit * ramp(thumb.Magnitude, TOUCH.deadzone, 1)
		if v.X ~= 0 then steer = math.sign(v.X) * math.min(1, math.abs(v.X) / TOUCH.steerFull) ^ TOUCH.steerCurve end
		up, down = math.max(up, ramp(-v.Y, TOUCH.pedalFrom, TOUCH.pedalFull)), math.max(down, ramp(v.Y, TOUCH.pedalFrom, TOUCH.pedalFull))
		if v.Y ~= 0 then pitch = math.sign(v.Y) * ramp(math.abs(v.Y), 0, TOUCH.pedalFull) end
	end
	-- Thrown sideways, the right stick whips the bike under the rider.
	local wx, wy = axis(weight.X), axis(weight.Y)
	out.bikeX = if math.abs(wx) > math.abs(wy) * PAD.whipDominance then curve(wx) else 0
	out.steer, out.up, out.down, out.pitch, out.heavy = steer, up, down, pitch, heavy
	out.light, out.trick, out.style = h.light == true or self.flick, h.trick == true or p.trick == true, h.style == true or p.style == true
	out.lightPressed, out.lightReleased = p.light == true, r.light == true
	out.trickPressed, out.stylePressed = p.trick == true, p.style == true
	p.light, p.trick, p.style = nil, nil, nil
	table.clear(r)
end

return Input
