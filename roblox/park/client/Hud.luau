local TweenService = game:GetService("TweenService")
local Park = game:GetService("ReplicatedStorage").Park
local Units, Eggs = require(Park.Units), require(Park.Eggs)
local Hud = {}
Hud.__index = Hud
local FONT = Font.fromEnum(Enum.Font.FredokaOne)
local GOLD, WHITE, INK = Color3.fromRGB(255, 212, 64), Color3.fromRGB(255, 250, 242), Color3.fromRGB(42, 39, 68)
local function make(class, props, parent)
	local o = Instance.new(class)
	for k, v in props do o[k] = v end
	o.Parent = parent
	return o
end
local function text(parent, size, pos, anchor, px, color)
	local t = make("TextLabel", { BackgroundTransparency = 1, Size = size, Position = pos, AnchorPoint = anchor, FontFace = FONT, TextSize = px, TextColor3 = color or WHITE, Text = "" }, parent)
	make("UIStroke", { Thickness = math.max(2, px / 13), Color = INK }, t)
	return t
end
local function clock(t)
	local ticks = math.floor(t * 100 + 0.5)
	return string.format("%d:%02d.%02d", math.floor(ticks / 6000), math.floor(ticks / 100) % 60, ticks % 100)
end

-- Painted faces only. Nothing here casts a shadow or stops a wheel.
local function sign(name, frame, w, h, reach, canvas)
	local face = make("Part", {
		Name = name, CFrame = frame, Size = Vector3.new(w, h, 0.01) * Units.studs,
		Transparency = 1, Anchored = true, CastShadow = false, CanCollide = false, CanTouch = false, CanQuery = false,
	}, workspace)
	local gui = make("SurfaceGui", {
		Face = Enum.NormalId.Back, CanvasSize = canvas or Vector2.new(w, h) * 100, MaxDistance = reach * Units.studs,
		LightInfluence = 0, Enabled = false,
	}, face)
	return gui
end

function Hud.new(player)
	local gui = make("ScreenGui", { Name = "CrownIsland", ResetOnSpawn = false, IgnoreGuiInset = true }, player:WaitForChild("PlayerGui"))
	local self = setmetatable({ gui = gui }, Hud)
	local view = workspace.CurrentCamera
	local scale = make("UIScale", {}, gui)
	local function fit() scale.Scale = math.clamp(view.ViewportSize.Y / 820, 0.55, 1.5) end
	view:GetPropertyChangedSignal("ViewportSize"):Connect(fit)
	fit()
	local mid = Vector2.new(0.5, 0.5)
	self.play = make("Frame", { Name = "Riding", Size = UDim2.fromScale(1, 1), BackgroundTransparency = 1, Visible = false }, gui)
	-- Match the shallow slope of the launch apron. Stretch the lettering
	-- along the ground to compensate for the low chase camera.
	local apron = CFrame.new(Units.at(0.1, 200.36, -1)) * CFrame.Angles(-math.pi / 2 - 0.03, 0, 0)
	local stencil = sign("Riding school", apron, 8.7, 2.8, 14, Vector2.new(1600, 300))
	self.keys = make("Frame", { BackgroundTransparency = 1, Size = UDim2.fromScale(1, 1) }, stencil)
	local function column(x)
		return make("TextLabel", {
			BackgroundTransparency = 1, Size = UDim2.fromScale(0.4, 1), Position = UDim2.fromScale(x, 0),
			TextColor3 = Color3.fromRGB(50, 66, 114), FontFace = FONT, TextSize = 50, LineHeight = 1.35, Text = "",
		}, self.keys)
	end
	self.left, self.right = column(0), column(0.6)
	local arch = sign("Finish clock", CFrame.new(Units.at(10, 13.45, -982.95)), 6, 1.7, 60)
	self.timer = make("TextLabel", {
		Size = UDim2.fromScale(1, 1), BackgroundColor3 = INK, BorderSizePixel = 0,
		FontFace = FONT, TextColor3 = GOLD, Text = "", TextSize = 125,
	}, arch)
	make("UICorner", { CornerRadius = UDim.new(0, 14) }, self.timer)

	-- One glance above the vanishing point. Share the space with the
	-- receipt so neither can cover a gate, the rider, or the touch controls.
	self.strip = make("Frame", {
		Name = "RideFeedback", AnchorPoint = mid, Position = UDim2.new(0.5, 0, 0, 84),
		Size = UDim2.new(1, 0, 0, 38), BackgroundTransparency = 1,
	}, self.play)
	make("UIListLayout", { FillDirection = Enum.FillDirection.Horizontal, HorizontalAlignment = Enum.HorizontalAlignment.Center,
		VerticalAlignment = Enum.VerticalAlignment.Center, Padding = UDim.new(0, 22) }, self.strip)
	local function item(order, color)
		local t = text(self.strip, UDim2.fromOffset(0, 36), UDim2.new(), mid, 30, color)
		t.Visible, t.AutomaticSize, t.LayoutOrder = false, Enum.AutomaticSize.X, order
		return t
	end
	self.what, self.notice, self.coins = item(1, WHITE), item(2, WHITE), item(3, GOLD)
	-- A scale width feeds back into the auto-sized label on every layout pass.
	local bar = make("Frame", { Position = UDim2.fromScale(0, 1), Size = UDim2.fromOffset(120, 5),
		BackgroundColor3 = INK, BorderSizePixel = 0, Visible = false }, self.what)
	self.fill = make("Frame", { Size = UDim2.fromScale(1, 1), BackgroundColor3 = GOLD, BorderSizePixel = 0 }, bar)
	self.bar = bar
	self.resultText = text(self.play, UDim2.new(0.94, 0, 0, 84), UDim2.new(0.5, 0, 0, 112), mid, 32)
	self.resultText.Visible = false
	-- the loading card
	self.cover = make("Frame", { Size = UDim2.fromScale(2, 2), Position = UDim2.fromScale(0.5, 0.5), AnchorPoint = mid, BackgroundColor3 = Color3.fromRGB(74, 150, 240), BorderSizePixel = 0, ZIndex = 20 }, gui)
	make("UIGradient", { Rotation = 90, Color = ColorSequence.new(Color3.fromRGB(180, 220, 255), Color3.fromRGB(255, 236, 200)) }, self.cover)
	local title = text(self.cover, UDim2.fromOffset(900, 120), UDim2.fromScale(0.5, 0.43), mid, 82, WHITE)
	title.Text, title.ZIndex = "CROWN ISLAND", 21
	local track = make("Frame", { AnchorPoint = mid, Position = UDim2.fromScale(0.5, 0.54), Size = UDim2.fromOffset(420, 20), BackgroundColor3 = INK, BorderSizePixel = 0, ZIndex = 21 }, self.cover)
	self.load = make("Frame", { Size = UDim2.fromScale(0, 1), BackgroundColor3 = GOLD, BorderSizePixel = 0, ZIndex = 22 }, track)
	for _, f in { track, self.load } do make("UICorner", { CornerRadius = UDim.new(1, 0) }, f) end
	make("UIStroke", { Thickness = 4, Color = INK }, track)
	return self
end
function Hud:progress(k) self.load.Size = UDim2.fromScale(k, 1) end
function Hud:ready()
	self.play.Visible = true
	local fade = TweenInfo.new(0.6)
	for _, o in self.cover:GetDescendants() do
		if o:IsA("TextLabel") then TweenService:Create(o, fade, { TextTransparency = 1 }):Play()
		elseif o:IsA("UIStroke") then TweenService:Create(o, fade, { Transparency = 1 }):Play()
		elseif o:IsA("Frame") then TweenService:Create(o, fade, { BackgroundTransparency = 1 }):Play() end
	end
	TweenService:Create(self.cover, fade, { BackgroundTransparency = 1 }):Play()
	task.delay(0.7, function() self.cover:Destroy() end)
end
function Hud:link(n, what)
	local now = os.clock()
	if what == "Big air" and self.named and now - self.named < 0.7 then
		what = self.trick
	elseif what ~= "Big air" then
		self.named, self.trick = now, what
	end
	self.what.Text = `×{n}  {what}`
	self.what.Visible, self.bar.Visible = true, true
end
function Hud:finish(n, landed)
	self.bar.Visible, self.what.Visible, self.named = false, false, nil
	if n >= 2 and not self.notice.Visible then
		self:shout(if landed then `×{n}  +{Eggs.chain(n)}` else `Lost ×{n}`, if landed then GOLD else WHITE)
	end
end
function Hud:coin(n)
	self.coins.Text = if n == 1 then "1 coin" else `{n} coins`
	self.coins.Visible = not self.notice.Visible
	self.untilCoin = (self.untilMessage or os.clock()) + 1.25
end
function Hud:clear()
	self.resultText.Visible, self.untilResult = false, nil
	self.strip.Visible = true
end
function Hud:shout(message, color)
	-- A ride event borrows the coin slot, leaving a live chain intact.
	self.coins.Visible, self.untilCoin = false, nil
	self.notice.Text, self.notice.TextColor3, self.notice.Visible = message, color or WHITE, true
	self.untilMessage = os.clock() + 1.2
end
function Hud:result(name, color, took, best, coins)
	local record = if not best or took < best then "New best!" else "Best " .. clock(best)
	self.strip.Visible = false
	self.resultText.Text = `{name}   {clock(took)}\n{record}    +{coins} coins`
	self.resultText.Visible, self.untilResult = true, os.clock() + 3
end
function Hud:place(touch, keys)
	self.keys.Parent.Enabled = not touch and keys ~= nil
	if not keys then return end
	-- The two input help rows are riding and tricks respectively.
	local rows = string.split(keys, "\n")
	for i, label in { self.left, self.right } do
		local actions = string.split(rows[i], "    ")
		if #actions == 4 then
			label.Text = actions[1] .. "    " .. actions[2] .. "\n" .. actions[3] .. "\n" .. actions[4]
		else
			label.Text = table.concat(actions, "\n")
		end
	end
end
function Hud:update(left, hold, z, elapsed)
	local now = os.clock()
	if self.untilResult and now >= self.untilResult then self:clear() end
	if self.untilCoin and now >= self.untilCoin then self.coins.Visible, self.untilCoin = false, nil end
	if self.untilMessage and now >= self.untilMessage then
		self.notice.Visible, self.untilMessage = false, nil
		self.coins.Visible = self.untilCoin ~= nil
	end
	if self.bar.Visible then self.fill.Size = UDim2.fromScale(math.clamp(left / hold, 0, 1), 1) end

	-- The arch is only in view for the final approach.
	local tick = if elapsed and z < -924 then math.floor(elapsed * 10) else nil
	if tick ~= self.lastTick then
		self.lastTick = tick
		self.timer.Parent.Enabled = tick ~= nil
		if tick then self.timer.Text = string.sub(clock(tick / 10), 1, -2) end
	end
end
return Hud
