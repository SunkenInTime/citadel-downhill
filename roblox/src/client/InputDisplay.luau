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
	local w,h = hud.w,hud.h
	local practice = app.run.mode=="park"
	local pad = controls.source=="pad"
	local dark = if practice then UI.ink else UI.white
	local group = UI.frame(hud.root,w-328,h-106,309,92)
	local list = {}
	local function hint(str,x,y,width)
		local l = UI.label(group,str,x,y,width,16,10,dark,true)
		if not practice then UI.softText(l) end
	end
	for _,v in {
		{"heavy","SHIFT","LB",1,43,49},{"left","A","‹",62,43,23},{"down","S","LT",89,43,23},
		{"right","D","›",116,43,23},{"up","W","RT",89,17,23},{"light","SPACE","A",153,43,77},
		{"trick","J","X",250,33,24},{"style","K","Y",277,33,24},
	} do
		local o = UI.frame(group,v[4],v[5],v[6],22,if practice then UI.white else UI.navy,if practice then 0.08 else 0.52,4)
		UI.stroke(o,dark,0.56)
		local label = UI.label(o,if pad then v[3] else v[2],0,0,v[6],22,11,dark,true)
		list[v[1]] = {button=o,label=label}
	end
	hint("pump",0,68,51)
	hint("pedal",74,0,53)
	hint("steer  /  brake",52,68,96)
	hint("hop",153,68,77)
	hint("trick    spin",235,62,79)
	group.Visible = w>938 and h>452
	return function()
		local i = app.run.input
		for key,v in list do
			local on = controls.held[key] or (key=="up" and i.up>0) or (key=="down" and i.down>0)
				or (key=="left" and i.steer<0) or (key=="right" and i.steer>0) or (key=="heavy" and i.heavy>0)
			local prompt = not practice and ((key=="up" and not app.run.usedPedal) or
				(key=="heavy" and app.run.usedPedal and not app.run.usedPump and app.run.s.runTime>4))
			v.button.BackgroundTransparency = if on or prompt then 0 else (if practice then 0.08 else 0.52)
			v.button.BackgroundColor3 = if on then UI.blue elseif prompt then UI.gold elseif practice then UI.white else UI.navy
			v.label.TextColor3 = if on then UI.white elseif prompt then UI.navy else dark
		end
	end
end

return InputDisplay
