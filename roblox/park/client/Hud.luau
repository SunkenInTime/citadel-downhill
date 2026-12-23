local TweenService = game:GetService("TweenService")
local Units = require(game:GetService("ReplicatedStorage").Park.Units)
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
--- A chunky card: rounded, inked edge, soft gradient.
local function card(parent, size, pos, anchor, color)
	local f = make("Frame", { Size = size, Position = pos, AnchorPoint = anchor, BackgroundColor3 = color or INK, BorderSizePixel = 0 }, parent)
	make("UICorner", { CornerRadius = UDim.new(0, 18) }, f)
	make("UIStroke", { Thickness = 4, Color = INK }, f)
	make("UIGradient", { Rotation = 90, Color = ColorSequence.new(Color3.new(1, 1, 1), Color3.fromRGB(200, 196, 226)) }, f)
	return f
end
local function clock(t) return string.format("%d:%05.2f", math.floor(t / 60), t % 60) end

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
	local on = self.play
	-- the chain
	self.count = text(on, UDim2.fromOffset(400, 76), UDim2.new(0.5, 0, 0, 92), mid, 68, GOLD)
	self.pulse = make("UIScale", {}, self.count)
	self.what = text(on, UDim2.fromOffset(500, 40), UDim2.new(0.5, 0, 0, 140), mid, 25)
	self.bar = make("Frame", { AnchorPoint = mid, Position = UDim2.new(0.5, 0, 0, 166), Size = UDim2.fromOffset(170, 10), BackgroundColor3 = INK, BorderSizePixel = 0, Visible = false }, on)
	self.fill = make("Frame", { Size = UDim2.fromScale(1, 1), BackgroundColor3 = GOLD, BorderSizePixel = 0 }, self.bar)
	for _, f in { self.bar, self.fill } do make("UICorner", { CornerRadius = UDim.new(1, 0) }, f) end
	make("UIStroke", { Thickness = 3, Color = INK }, self.bar)
	-- coins and the run
	self.coins = text(on, UDim2.fromOffset(240, 60), UDim2.new(1, -34, 0, 76), Vector2.new(1, 0.5), 44, GOLD)
	self.coins.TextXAlignment, self.coins.Text = Enum.TextXAlignment.Right, "0"
	-- a coin beside the number, so the number means something
	local coin = make("Frame", { Size = UDim2.fromOffset(34, 34), Position = UDim2.new(1, -50, 0, 77), AnchorPoint = mid, BackgroundColor3 = GOLD, BorderSizePixel = 0 }, on)
	make("UICorner", { CornerRadius = UDim.new(1, 0) }, coin)
	make("UIStroke", { Thickness = 3, Color = INK }, coin)
	local dot = make("Frame", { Size = UDim2.fromScale(0.5, 0.5), Position = UDim2.fromScale(0.5, 0.5), AnchorPoint = mid, BackgroundColor3 = Color3.fromRGB(255, 240, 170), BorderSizePixel = 0, Rotation = 45 }, coin)
	make("UICorner", { CornerRadius = UDim.new(0, 3) }, dot)
	self.coins.Position = UDim2.new(1, -78, 0, 76)
	self.coinPulse = make("UIScale", {}, self.coins)
	self.line = text(on, UDim2.fromOffset(360, 30), UDim2.new(1, -34, 0, 122), Vector2.new(1, 0.5), 24)
	self.time = text(on, UDim2.fromOffset(360, 44), UDim2.new(1, -34, 0, 156), Vector2.new(1, 0.5), 38)
	for _, t in { self.line, self.time } do t.TextXAlignment = Enum.TextXAlignment.Right end
	-- speed: the number, and a bar under it that fills all the way to flat out
	self.speed = text(on, UDim2.fromOffset(200, 70), UDim2.new(1, -92, 1, -74), Vector2.new(1, 0.5), 66)
	self.speed.TextXAlignment = Enum.TextXAlignment.Right
	self.unit = text(on, UDim2.fromOffset(60, 30), UDim2.new(1, -30, 1, -62), Vector2.new(1, 0.5), 24)
	self.unit.Text = "km/h"
	self.gauge = make("Frame", { AnchorPoint = Vector2.new(1, 0.5), Position = UDim2.new(1, -34, 1, -30), Size = UDim2.fromOffset(210, 14), BackgroundColor3 = INK, BorderSizePixel = 0 }, on)
	self.pace = make("Frame", { Size = UDim2.fromScale(0, 1), BackgroundColor3 = WHITE, BorderSizePixel = 0 }, self.gauge)
	for _, f in { self.gauge, self.pace } do make("UICorner", { CornerRadius = UDim.new(1, 0) }, f) end
	make("UIStroke", { Thickness = 3, Color = INK }, self.gauge)
	-- words
	self.big = text(gui, UDim2.fromOffset(900, 90), UDim2.fromScale(0.5, 0.36), mid, 62)
	self.big.TextTransparency, self.big.UIStroke.Transparency = 1, 1
	self.keys = text(on, UDim2.fromOffset(620, 80), UDim2.new(0, 28, 1, -26), Vector2.new(0, 1), 25)
	self.keys.TextXAlignment, self.keys.TextYAlignment = Enum.TextXAlignment.Left, Enum.TextYAlignment.Bottom
	-- the loading card
	self.cover = make("Frame", { Size = UDim2.fromScale(2, 2), Position = UDim2.fromScale(0.5, 0.5), AnchorPoint = mid, BackgroundColor3 = Color3.fromRGB(74, 150, 240), BorderSizePixel = 0, ZIndex = 20 }, gui)
	make("UIGradient", { Rotation = 90, Color = ColorSequence.new(Color3.fromRGB(180, 220, 255), Color3.fromRGB(255, 236, 200)) }, self.cover)
	local title = text(self.cover, UDim2.fromOffset(900, 120), UDim2.fromScale(0.5, 0.46), mid, 96, WHITE)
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
local function pop(s, k) s.Scale = k; TweenService:Create(s, TweenInfo.new(0.3, Enum.EasingStyle.Back), { Scale = 1 }):Play() end
function Hud:link(n, what)
	self.paid, self.what.TextColor3 = nil, WHITE
	-- A named trick is not wiped off by the landing that came with it.
	local now = os.clock()
	if what == "Big air" and self.named and now - self.named < 0.7 then what = self.what.Text elseif what ~= "Big air" then self.named = now end
	self.count.Text, self.what.Text, self.bar.Visible = "x" .. n, what, true
	self.count.TextColor3 = GOLD:Lerp(Units.tints.pink, math.clamp((n - 3) / 9, 0, 1))
	pop(self.pulse, 1.22)
end
function Hud:finish(n, landed)
	self.count.Text, self.what.Text, self.bar.Visible = "", "", false
	-- Paid where the counter was, out of the way of the road.
	if n >= 2 then
		local mine = {}
		self.paid = mine
		self.what.Text, self.what.TextColor3 = if landed then `Chain x{n}   +{n * n}` else `Lost x{n}`, if landed then GOLD else Units.tints.red
		task.delay(0.9, function() if self.paid == mine then self.what.Text, self.what.TextColor3, self.paid = "", WHITE, nil end end)
	end
end
function Hud:coin(n) self.coins.Text = tostring(n); pop(self.coinPulse, 1.25) end
function Hud:clear() if self.panel then self.panel:Destroy(); self.panel = nil end end
function Hud:shout(message, color)
	local b = self.big
	b.Text, b.TextColor3, b.TextTransparency, b.UIStroke.Transparency = message, color or WHITE, 0, 0
	b.Position = UDim2.fromScale(0.5, 0.42)
	TweenService:Create(b, TweenInfo.new(0.35, Enum.EasingStyle.Back), { Position = UDim2.fromScale(0.5, 0.36) }):Play()
	local fade = TweenInfo.new(0.5, Enum.EasingStyle.Quad, Enum.EasingDirection.In, 0, false, 1.2)
	TweenService:Create(b, fade, { TextTransparency = 1 }):Play()
	TweenService:Create(b.UIStroke, fade, { Transparency = 1 }):Play()
end
function Hud:result(name, color, took, best, coins)
	if self.panel then self.panel:Destroy() end
	local p = card(self.gui, UDim2.fromOffset(440, 250), UDim2.new(0.5, 0, 0.3, -40), Vector2.new(0.5, 0.5), color)
	self.panel = p
	local record = not best or took < best
	for i, r in { { name, 40, WHITE }, { clock(took), 72, GOLD }, { if record then "New best!" else "Best " .. clock(best), 30, WHITE }, { `{coins} coins on the way`, 26, WHITE } } do
		text(p, UDim2.new(1, 0, 0, 50), UDim2.new(0.5, 0, 0, ({ 42, 106, 166, 208 })[i]), Vector2.new(0.5, 0.5), r[2], r[3]).Text = r[1]
	end
	local s = make("UIScale", {}, p)
	pop(s, 0.4)
	-- Gone in a few seconds, or as soon as the next run starts.
	task.delay(3, function() if p.Parent then TweenService:Create(s, TweenInfo.new(0.25, Enum.EasingStyle.Back, Enum.EasingDirection.In), { Scale = 0 }):Play(); task.wait(0.3); p:Destroy() end end)
end
function Hud:place(touch)
	local y = if touch then UDim2.new(1, -92, 0, 128) else UDim2.new(1, -92, 1, -74)
	self.speed.Position = y
	self.unit.Position = y + UDim2.fromOffset(62, 12)
	self.gauge.Position = y + UDim2.fromOffset(58, 44)
	self.line.Position, self.time.Position = UDim2.new(if touch then 0 else 1, if touch then 390 else -34, 0, if touch then 40 else 122), UDim2.new(if touch then 0 else 1, if touch then 390 else -34, 0, if touch then 74 else 156)
end
function Hud:update(left, hold, speed, run, t)
	self.fill.Size = UDim2.fromScale(math.clamp(left / hold, 0, 1), 1)
	local kmh = tostring(math.floor(speed * 3.6 + 0.5))
	if kmh ~= self.kmh then
		self.kmh = kmh
		self.speed.Text = kmh
		local hot = math.clamp((speed - 20) / 14, 0, 1)
		self.pace.Size = UDim2.fromScale(math.clamp(speed / 40, 0, 1), 1)
		self.pace.BackgroundColor3 = WHITE:Lerp(GOLD, math.min(1, hot * 2)):Lerp(Units.tints.orange, math.max(0, hot * 2 - 1))
	end
	if run ~= self.run then self.run = run; self.line.Text = run or ""; if not run then self.time.Text = "" end end
	if run then self.time.Text = clock(t) end
end
return Hud
