-- Native hit targets and text. The wordmark and the plan symbols are the
-- game's own SVGs rasterized at build time, all in session-local content.
local Players = game:GetService("Players")
local Assets = game:GetService("AssetService")
local Mesh = require(script.Parent.Mesh)
local Data = require(script.Parent.Data)
local yard = require(game:GetService("ReplicatedStorage").Engine.world.course.yard)
local UI = {
	white = Color3.fromHex("FFFFFF"), ivory = Color3.fromHex("FFF4D6"), gold = Color3.fromHex("FFDF99"),
	paper = Color3.fromHex("F8FBFE"), blue = Color3.fromHex("145BDD"), ink = Color3.fromHex("0C294B"),
	navy = Color3.fromHex("162E4C"), dim = Color3.fromHex("456381"), edge = Color3.fromHex("CBDEEF"),
	pale = Color3.fromHex("E3F0FF"), green = Color3.fromHex("70F2C9"), red = Color3.fromHex("FFB29C"),
	heavy = Enum.Font.GothamBold, medium = Enum.Font.GothamMedium,
}
local icons = {"cube","map","edit","retry","close","lines","link","camera"}
for _, name in yard.palette do table.insert(icons,name) end
table.insert(icons,"star")
local images = {}
local dimensions = {Controller=Vector2.new(684,768),Logo=Vector2.new(910,392),Icons=Vector2.new(512,320),Wash=Vector2.new(256,144)}
local function imageContent(name)
	if not images[name] then
		local size = dimensions[name]
		local image = assert(Assets:CreateEditableImage({Size=size}))
		image:WritePixelsBuffer(Vector2.zero,size,Data.read(name))
		-- The loading screen itself needs the logo. Let it appear
		-- immediately, before the asynchronous image conversions.
		images[name] = if name=="Logo" then Content.fromObject(image) else Mesh.freeze(image)
	end
	return images[name]
end

-- Finish converting remaining images before the menus become interactive.
-- A first controller input must never suspend a HUD swap.
function UI.prepare()
	for name in dimensions do imageContent(name) end
end

function UI.screen()
	local gui = Instance.new("ScreenGui")
	gui.Name = "Citadel"
	-- Projected labels and controls use Camera.ViewportSize. Its origin
	-- excludes the phone cutout and still includes Roblox's top bar.
	gui.ScreenInsets = Enum.ScreenInsets.DeviceSafeInsets
	gui.ClipToDeviceSafeArea = false
	gui.ResetOnSpawn = false
	gui.ZIndexBehavior = Enum.ZIndexBehavior.Sibling
	gui.DisplayOrder = 3
	gui.Parent = Players.LocalPlayer:WaitForChild("PlayerGui")
	local canvas = UI.frame(gui,0,0,1,1)
	local scale = Instance.new("UIScale",canvas)
	return gui,canvas,scale
end

function UI.resize(canvas,scale,size,touch,ride)
	local small = math.min(size.X,size.Y)
	local k = math.clamp(math.min(math.max(size.X,size.Y)/1100,small/660),0.68,1.85)
	-- Keep text and tap targets close to device points on a phone.
	-- A ride needs room for both thumbs and the cue between them.
	-- The web ride uses fixed keycaps and margins on a laptop. At 4K let
	-- them grow with the shorter side, without scaling up on ultrawide.
	if ride and not touch then
		k = math.min(k,math.max(1,math.min(size.X/1680,size.Y/960)))
	end
	if touch then
		local wide = size.X > size.Y*1.38
		local minWidth = if ride then (if wide then 840 else 500) else 420
		local minHeight = if ride then 470 else 420
		k = math.max(k,math.min(size.X/minWidth,size.Y/minHeight,1))
	end
	scale.Scale = k
	local w,h = math.ceil(size.X/k),math.ceil(size.Y/k)
	canvas.Size = UDim2.fromOffset(w,h)
	return w,h,math.ceil(60/k)
end

function UI.round(object,n)
	local corner = Instance.new("UICorner")
	corner.CornerRadius = UDim.new(0,n)
	corner.Parent = object
	return object
end

function UI.stroke(object,color,alpha,weight)
	local border = Instance.new("UIStroke")
	border.Color = color
	border.Transparency = alpha or 0
	border.ApplyStrokeMode = Enum.ApplyStrokeMode.Border
	border.Thickness = weight or 1
	border.Parent = object
	return border
end

local function widget(kind,parent,x,y,w,h,fill,alpha,radius)
	local o = Instance.new(kind)
	o.BorderSizePixel = 0
	o.Position = UDim2.fromOffset(math.round(x),math.round(y))
	o.Size = UDim2.fromOffset(math.round(w),math.round(h))
	o.BackgroundColor3 = fill or UI.white
	o.BackgroundTransparency = if fill then alpha or 0 else 1
	if radius then UI.round(o,radius) end
	o.Parent = parent
	return o
end

function UI.frame(parent,x,y,w,h,fill,alpha,radius)
	return widget("Frame",parent,x,y,w,h,fill,alpha,radius)
end

-- Use native inertia and drag cancellation. The content height stays
-- fixed when a player selects a different course in a scrolled list.
function UI.scroll(parent,x,y,w,h,contentHeight)
	local pane = widget("ScrollingFrame",parent,x,y,w,h)
	pane.ScrollingDirection = Enum.ScrollingDirection.Y
	pane.CanvasSize = UDim2.fromOffset(0,math.ceil(contentHeight))
	pane.ScrollBarThickness = 4
	pane.ScrollBarImageColor3 = UI.dim
	pane.ElasticBehavior = Enum.ElasticBehavior.WhenScrollable
	return pane
end

function UI.text(o,str,size,ink,bold,align)
	o.Text = str
	o.TextColor3 = ink or UI.ink
	o.TextSize = size
	o.Font = if bold then UI.heavy else UI.medium
	o.TextXAlignment = if align=="left" then Enum.TextXAlignment.Left elseif align=="right" then Enum.TextXAlignment.Right else Enum.TextXAlignment.Center
	o.TextYAlignment = Enum.TextYAlignment.Center
	return o
end

function UI.label(parent,str,x,y,w,h,size,ink,bold,align)
	return UI.text(widget("TextLabel",parent,x,y,w,h),str,size,ink,bold,align)
end

function UI.button(parent,str,x,y,w,h,fn,fill,ink,size,radius)
	local o = widget("TextButton",parent,x,y,w,h,fill,0,if fill then radius or 7 else nil)
	UI.text(o,str,size or 14,ink,true)
	o.AutoButtonColor = fill~=nil
	o.Selectable = false
	o.Activated:Connect(fn)
	return o
end

function UI.image(parent,name,x,y,w,h)
	local o = widget("ImageLabel",parent,x,y,w,h)
	o.ImageContent = imageContent(name)
	return o
end

function UI.icon(parent,name,x,y,size,ink)
	local icon = UI.image(parent,"Icons",x,y,size,size)
	local index = assert(table.find(icons,name),"Unknown icon: "..tostring(name))-1
	icon.ImageRectOffset = Vector2.new(index%8*64,math.floor(index/8)*64)
	icon.ImageRectSize = Vector2.new(64,64)
	icon.ImageColor3 = ink or UI.blue
	return icon
end

function UI.softText(o)
	o.TextStrokeTransparency = 0.63
	o.TextStrokeColor3 = Color3.fromHex("081C50")
	return o
end

function UI.feather(o)
	local g = Instance.new("UIGradient")
	g.Transparency = NumberSequence.new({
		NumberSequenceKeypoint.new(0,1),NumberSequenceKeypoint.new(0.24,0),
		NumberSequenceKeypoint.new(0.76,0),NumberSequenceKeypoint.new(1,1),
	})
	g.Parent = o
	return o
end

function UI.panel(parent,x,y,w,h)
	for i = 3,1,-1 do UI.frame(parent,x-4*i,y-i,w+8*i,h+6*i,UI.ink,0.963,16+3*i) end
	local card = UI.frame(parent,x,y,w,h,UI.paper,0.015,14)
	UI.stroke(card,UI.white,0.65)
	return card
end

function UI.clock(t)
	local centis = math.round(t*100)
	return string.format("%d:%02d.%02d",math.floor(centis/6000),math.floor(centis/100)%60,centis%100)
end

return UI
