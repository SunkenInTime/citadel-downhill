-- Same pressure fills, moving thumbsticks and button silhouettes as InputViz.
local UI = require(script.Parent.UI)
local Data = require(script.Parent.Data)
local keyFor = {
	a="ButtonA", b="ButtonB", x="ButtonX", y="ButtonY", view="ButtonSelect",
	lb="ButtonL1", rb="ButtonR1", dUp="DPadUp", dDown="DPadDown", dLeft="DPadLeft", dRight="DPadRight",
}
local rects

return function(hud,app)
	local controls = app.controls
	if not rects then rects=game.HttpService:JSONDecode(buffer.tostring(Data.read("PadRects"))) end
	local practice = app.run.mode=="park"
	local width = if practice then 167 else 184
	local scale = width/684
	local y = hud.h-(if practice then 21 else 120)-452*scale
	local group = UI.frame(hud.root,hud.w-width-32,y,width,452*scale)
	group.Visible = hud.w>888 and hud.h>452
	local function layer(key,ink)
		local r = rects[key]
		local part = UI.image(group,"Controller",r[5]*scale,r[6]*scale,r[3]*scale,r[4]*scale)
		part.ImageRectOffset = Vector2.new(r[1],r[2])
		part.ImageRectSize = Vector2.new(r[3],r[4])
		part.ImageColor3 = ink or UI.white
		return part
	end
	local stroke = if practice then UI.ink else UI.white
	local shade = layer("body",if practice then UI.white else UI.navy)
	shade.Position = UDim2.fromOffset(0,1)
	shade.ImageTransparency=0.25
	layer("body",stroke).ImageTransparency=0.09
	local buttons = {}
	for key,code in keyFor do buttons[code]=layer(key) end

	local function stick(key)
		local home,tip = layer(key,stroke),layer(key,stroke)
		home.ImageTransparency=0.72
		return function(v)
			if v.Magnitude>1 then v=v.Unit end
			tip.Position = home.Position+UDim2.fromOffset(v.X*16*scale,-v.Y*16*scale)
		end
	end
	local function trigger(key)
		local t,r=layer(key),rects[key]
		t.ImageTransparency=0.15
		if practice then t.ImageColor3 = UI.blue end
		return function(value)
			local fill = math.round(value*r[4])
			t.Visible=fill>0
			if fill==0 then return end
			local offset=r[4]-fill
			t.ImageRectOffset = Vector2.new(r[1],r[2]+offset)
			t.ImageRectSize = Vector2.new(r[3],fill)
			t.Size = UDim2.fromOffset(r[3]*scale,fill*scale)
			t.Position=UDim2.fromOffset(r[5]*scale,(r[6]+offset)*scale)
		end
	end
	local ls,rs = stick("ls"),stick("rs")
	local lt,rt = trigger("lt"),trigger("rt")
	return function()
		for code,o in buttons do o.Visible=controls.byInput[code]~=nil end
		ls(controls.stick)
		rs(controls.weight)
		lt(controls.lt)
		rt(controls.rt)
	end
end
