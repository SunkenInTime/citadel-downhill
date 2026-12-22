-- Keyboard, gamepad and touch through the Input Action System, turned into the frame the physics reads.
local Input = {}
Input.__index = Input
local K = Enum.KeyCode
local buttons = {
	-- action = { keys, touch label, touch position }
	up = { { K.W, K.Up }, "GO", UDim2.new(1, -96, 1, -96), 118 },
	down = { { K.S, K.Down }, "BRAKE", UDim2.new(1, -226, 1, -70), 84 },
	left = { { K.A, K.Left }, "◀", UDim2.new(0, 72, 1, -88), 104 },
	right = { { K.D, K.Right }, "▶", UDim2.new(0, 192, 1, -88), 104 },
	light = { { K.Space, K.ButtonA }, "HOP", UDim2.new(1, -84, 1, -232), 92 },
	heavy = { { K.LeftShift, K.RightShift, K.ButtonB, K.ButtonL1 }, "DIVE", UDim2.new(1, -196, 1, -186), 82 },
	trick = { { K.J, K.E, K.MouseLeftButton, K.ButtonX }, "TRICK", UDim2.new(1, -302, 1, -160), 82 },
	style = { { K.K, K.F, K.MouseRightButton, K.ButtonY }, "FLIP", UDim2.new(1, -190, 1, -290), 82 },
	reset = { { K.R, K.ButtonSelect }, "↺", UDim2.new(1, -60, 0, 90), 56 },
}

function Input.new(gui)
	local self = setmetatable({ held = {}, pressed = {}, released = {} }, Input)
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
		action.Pressed:Connect(function() self.held[name], self.pressed[name] = true, true end)
		action.Released:Connect(function() self.held[name], self.released[name] = nil, true end)
		action.Parent = context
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
	self.gas = analog("gas", Enum.InputActionType.Direction1D, K.ButtonR2)
	self.stop = analog("stop", Enum.InputActionType.Direction1D, K.ButtonL2)
	context.Parent = script
	local UIS = game:GetService("UserInputService")
	local function show() touch.Visible = UIS.PreferredInput == Enum.PreferredInput.Touch end
	UIS:GetPropertyChangedSignal("PreferredInput"):Connect(show)
	show()
	return self
end

function Input:take(name)
	local was = self.pressed[name]
	self.pressed[name] = nil
	return was
end

function Input:sample(out)
	local h, p, r = self.held, self.pressed, self.released
	local stick = self.stick:GetState()
	local steer = (if h.right then 1 else 0) - (if h.left then 1 else 0)
	if math.abs(stick.X) > 0.16 then steer = math.sign(stick.X) * ((math.abs(stick.X) - 0.16) / 0.84) ^ 1.4 end
	local up = math.max(if h.up then 1 else 0, self.gas:GetState())
	local down = math.max(if h.down then 1 else 0, self.stop:GetState())
	out.steer, out.up, out.down = steer, up, down
	out.pitch = if math.abs(stick.Y) > 0.16 then -stick.Y else down - up
	out.heavy = if h.heavy then 1 else 0
	out.light, out.trick, out.style = h.light == true, h.trick == true or p.trick == true, h.style == true or p.style == true
	out.lightPressed, out.lightReleased = p.light == true, r.light == true
	out.trickPressed, out.stylePressed = p.trick == true, p.style == true
	out.bikeX = 0
	p.light, p.trick, p.style = nil, nil, nil
	table.clear(r)
end

return Input
