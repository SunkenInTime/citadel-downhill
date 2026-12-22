local TweenService = game:GetService("TweenService")
local Hud = {}
Hud.__index = Hud
local FONT = Font.fromEnum(Enum.Font.FredokaOne)
local GOLD, WHITE, INK = Color3.fromRGB(255, 210, 60), Color3.new(1, 1, 1), Color3.fromRGB(28, 34, 60)

local function text(parent, size, pos, anchor, px, color)
	local t = Instance.new("TextLabel")
	t.BackgroundTransparency, t.Size, t.Position, t.AnchorPoint = 1, size, pos, anchor
	t.FontFace, t.TextSize, t.TextColor3, t.Text = FONT, px, color or WHITE, ""
	local edge = Instance.new("UIStroke")
	edge.Thickness, edge.Color, edge.Parent = math.max(2, px / 14), INK, t
	t.Parent = parent
	return t
end

function Hud.new(player)
	local gui = Instance.new("ScreenGui")
	gui.Name, gui.ResetOnSpawn, gui.IgnoreGuiInset = "BikePark", false, true
	gui.Parent = player:WaitForChild("PlayerGui")
	local self = setmetatable({ gui = gui }, Hud)
	local mid = Vector2.new(0.5, 0.5)
	self.count = text(gui, UDim2.fromOffset(400, 100), UDim2.new(0.5, 0, 0, 108), mid, 86, GOLD)
	self.what = text(gui, UDim2.fromOffset(500, 40), UDim2.new(0.5, 0, 0, 172), mid, 32)
	local bar = Instance.new("Frame")
	bar.AnchorPoint, bar.Position, bar.Size = mid, UDim2.new(0.5, 0, 0, 204), UDim2.fromOffset(220, 12)
	bar.BackgroundColor3, bar.BorderSizePixel, bar.Visible = INK, 0, false
	local fill = Instance.new("Frame")
	fill.Size, fill.BackgroundColor3, fill.BorderSizePixel, fill.Parent = UDim2.fromScale(1, 1), GOLD, 0, bar
	for _, f in { bar, fill } do
		local round = Instance.new("UICorner")
		round.CornerRadius, round.Parent = UDim.new(1, 0), f
	end
	bar.Parent = gui
	self.bar, self.fill = bar, fill
	self.big = text(gui, UDim2.fromOffset(700, 80), UDim2.fromScale(0.5, 0.4), mid, 58)
	self.big.TextTransparency = 1
	self.keys = text(gui, UDim2.fromOffset(420, 190), UDim2.new(0, 24, 1, -24), Vector2.new(0, 1), 22)
	self.keys.TextXAlignment, self.keys.TextYAlignment = Enum.TextXAlignment.Left, Enum.TextYAlignment.Bottom
	local scale = Instance.new("UIScale")
	scale.Parent = self.count
	self.scale = scale
	return self
end

function Hud:link(n, what)
	self.count.Text, self.what.Text = "x" .. n, what
	self.bar.Visible = true
	self.scale.Scale = 1.45
	TweenService:Create(self.scale, TweenInfo.new(0.3, Enum.EasingStyle.Back), { Scale = 1 }):Play()
end
function Hud:finish(n, landed)
	self.count.Text, self.what.Text, self.bar.Visible = "", "", false
	if n < 2 then return end
	self:shout(if landed then `Chain x{n}   +{n * n} coins` else `Lost x{n}`, if landed then GOLD else Color3.fromRGB(255, 110, 110))
end
function Hud:shout(message, color)
	local b = self.big
	b.Text, b.TextColor3, b.TextTransparency, b.UIStroke.Transparency = message, color or WHITE, 0, 0
	b.Position = UDim2.fromScale(0.5, 0.42)
	TweenService:Create(b, TweenInfo.new(0.35, Enum.EasingStyle.Back), { Position = UDim2.fromScale(0.5, 0.36) }):Play()
	local fade = TweenInfo.new(0.5, Enum.EasingStyle.Quad, Enum.EasingDirection.In, 0, false, 1.1)
	TweenService:Create(b, fade, { TextTransparency = 1 }):Play()
	TweenService:Create(b.UIStroke, fade, { Transparency = 1 }):Play()
end
function Hud:update(left, hold) self.fill.Size = UDim2.fromScale(math.clamp(left / hold, 0, 1), 1) end
return Hud
