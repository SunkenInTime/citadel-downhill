-- Input, timing and hold indicators are all driven by the controls supplied to
-- the physics step. A tap remains a tap even if it falls between two frames.
local U = game:GetService("UserInputService")
local UI = require(script.Parent.UI)
local touch = require(game.ReplicatedStorage.Engine.config.controls).TOUCH
local InputDisplay = {}
local function ring(parent,x,y,r,alpha)
	local o = UI.frame(parent,x-r,y-r,2*r,2*r,UI.navy,alpha,r)
	UI.stroke(o,UI.white,0.52,1.5)
	return o
end

function InputDisplay.mobile(hud,app)
	local root,w,h = hud.root,hud.w,hud.h
	local controls = app.controls
	local compact = w<780
	local radius = if compact then 48 else 61
	local pad = Vector2.new(radius+39,h-radius-41)
	local left = UI.frame(root,0,h*0.56,w*0.48,h*0.44)
	left.Active = true
	local field = ring(root,pad.X,pad.Y,radius,0.6)
	local knob = ring(field,radius,radius,radius*0.48,0.35)
	knob.BackgroundColor3 = UI.white
	for _,entry in {{"PEDAL",-1},{"BRAKE",1}} do
		UI.softText(UI.label(field,entry[1],0,radius+(radius+12)*entry[2]-10,2*radius,20,10,UI.white,true))
	end
	local thumb,center
	local function position(input)
		return Vector2.new(input.Position.X,input.Position.Y)/hud.scale.Scale
	end
	local function move(input)
		if thumb~=input then return end
		local p = position(input)
		local v = (p-center)/touch.radius
		if v.Magnitude>1 then v=v.Unit;center=p-v*touch.radius end
		field.Position=UDim2.fromOffset(center.X-radius,center.Y-radius)
		knob.Position=UDim2.fromOffset((v.X+1)*radius-radius*0.48,(v.Y+1)*radius-radius*0.48)
		controls.touch = v
	end
	left.InputBegan:Connect(function(input)
		if input.UserInputType~=Enum.UserInputType.Touch or thumb then return end
		thumb,center = input,position(input)
		move(input)
	end)
	table.insert(hud.bindings,U.InputChanged:Connect(move))
	table.insert(hud.bindings,U.InputEnded:Connect(function(input)
		if thumb~=input then return end
		thumb = nil
		controls.touch = Vector2.zero
		field.Position = UDim2.fromOffset(pad.X-radius,pad.Y-radius)
		knob.Position = UDim2.fromOffset(radius*0.52,radius*0.52)
	end))
	local buttons = {}
	local factor = if compact then 0.81 else 1
	for _,v in {
		{"heavy","PUMP",182,68,36},{"light","HOP",74,85,43},
		{"trick","TRICK",161,166,36},{"style","SPIN",61,198,36},
	} do
		local o = ring(root,w-v[3]*factor,h-v[4]*factor,v[5]*factor,0.5)
		o.Active = true
		UI.softText(UI.label(o,v[2],0,0,2*v[5]*factor,2*v[5]*factor,12,UI.white,true))
		o.InputBegan:Connect(function(input)
			if input.UserInputType==Enum.UserInputType.Touch then controls:down(input,v[1],"touch") end
		end)
		buttons[v[1]]=o
	end
	return function()
		for key,o in buttons do
			o.BackgroundColor3 = if controls.held[key] then UI.blue else UI.navy
		end
	end
end

function InputDisplay.desktop(hud,app)
	local controls = app.controls
	if controls.source=="pad" then return require(script.Parent.Controller)(hud,app) end
	local w,h = hud.w,hud.h
	local practice = app.run.mode=="park"
	local dark = if practice then UI.ink else UI.white
	local group = UI.frame(hud.root,w-353,h-(if practice then 107 else 202),324,92)
	local list = {}
	local function hint(str,x,y,width)
		local l = UI.label(group,str,x,y,width,16,10,dark,true)
		if not practice then UI.softText(l) end
	end
	local border = if practice then UI.dim else UI.white
	local idle = if practice then UI.paper else Color3.fromHex("091642")
	local onColor = if practice then UI.blue else Color3.fromHex("FFD98A")
	local transparency = if practice then 0.14 else 0.7
	for _,v in {
		{"heavy","SHIFT",0,47,52},{"left","A",74,47,25},{"down","S",103,47,25},
		{"right","D",132,47,25},{"up","W",103,18,25},{"light","SPACE",180,47,79},
		{"trick",if practice then "J" else "L",272,47,23},{"style",if practice then "K" else "R",298,47,23},
	} do
		local mouse = v[3]>=272 and not practice
		local o = UI.frame(group,v[3],if mouse then 33 else v[4],v[5],if mouse then 27 else 25,idle,transparency,if mouse then 7 else 4)
		local outline = UI.stroke(o,border,0.28)
		local label = UI.label(o,v[2],0,0,v[5],25,11,dark,true)
		list[v[1]] = {button=o,label=label,outline=outline}
	end
	if not practice then UI.stroke(UI.frame(group,272,63,49,9,idle,transparency,6),border,0.48) end
	hint("pump",0,76,52)
	hint("pedal",89,-1,53)
	hint(if practice then "steer · S brake / reverse" else "steer · S brake",52,76,128)
	hint("hop",180,76,79)
	hint("trick · spin",262,76,68)
	group.Visible = w>938 and h>452
	return function()
		local i = app.run.input
		for key,v in list do
			local on = controls.held[key] or (key=="up" and i.up>0) or (key=="down" and i.down>0)
				or (key=="left" and i.steer<0) or (key=="right" and i.steer>0) or (key=="heavy" and i.heavy>0)
			local prompt = not practice and ((key=="up" and not app.run.usedPedal) or
				(key=="heavy" and app.run.usedPedal and not app.run.usedPump and app.run.s.runTime>4))
			local state = if on then 2 elseif prompt then 1 else 0
			if v.state==state then continue end
			v.state = state
			v.button.BackgroundTransparency = if on then 0 else transparency
			v.button.BackgroundColor3 = if on then onColor else idle
			v.outline.Color = if on or prompt then onColor else border
			v.outline.Thickness = if prompt then 2 else 1
			v.label.TextColor3 = if on then (if practice then UI.white else UI.navy) elseif prompt then UI.gold else dark
		end
	end
end

return InputDisplay