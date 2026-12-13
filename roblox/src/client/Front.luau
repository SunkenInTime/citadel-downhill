local UI = require(script.Parent.UI)
local Front = {}
Front.names = {"Descent · Time Attack","Descent · Flow Score","Endless Alpine Flow","Sandbox"}
Front.modes = {"timeAttack","flowScore","endless","park"}
local gold = UI.gold

function Front.loading(hud)
	local w,h = hud.w,hud.h
	local layer = UI.frame(hud.root,0,0,w,h,Color3.fromHex("101F57"))
	local g = Instance.new("UIGradient")
	g.Color = ColorSequence.new(Color3.fromHex("426ACC"),Color3.fromHex("101D40"))
	g.Rotation,g.Parent = 75,layer
	local width = math.min(365,w*0.67,h*0.65)
	local height = width*224/520
	UI.image(layer,"Logo",(w-width)/2,h*0.45-height/2,width,height)
	local y = h*0.45+height/2+44
	local meter = UI.frame(layer,(w-width)/2,y,width,2,UI.white,0.78)
	local progress = UI.frame(meter,0,0,1,2,gold)
	local status = UI.label(layer,"",0,y+16,w,22,15,UI.ivory)
	hud.progress = function(value,message)
		progress.Size = UDim2.fromScale(value,1)
		status.Text = message
	end
end

function Front.title(hud,app)
	local w,h = hud.w,hud.h
	local root = hud.root
	local portrait = w<h
	if portrait then
		local tint=UI.frame(root,0,0,w,h,Color3.fromHex("102654"))
		local gradient=Instance.new("UIGradient",tint)
		gradient.Transparency=NumberSequence.new({
			NumberSequenceKeypoint.new(0,0.29), NumberSequenceKeypoint.new(0.56,0.46),
			NumberSequenceKeypoint.new(0.80,0.93),NumberSequenceKeypoint.new(1,0.53),
		})
		gradient.Rotation=90
	else
		UI.image(root,"Wash",0,0,w,h)
	end
	local width = if portrait then math.min(w*0.79,h*0.36) else math.min(w*0.281,h*0.55,540)
	local height = width*224/520
	local x = if portrait then (w-width)/2 else w*0.054
	local y = if portrait then hud.safe+14 else math.max(hud.safe+3,h*0.108)
	UI.image(root,"Logo",x,y,width,height)
	local step = math.clamp(h*0.061,38,61)
	local listY = y+height+math.clamp(h*0.052,22,65)
	if hud.source=="touch" then step=math.max(step,math.min(49,(h-listY-55)/4)) end
	local size = math.clamp(width*0.048,if hud.source=="touch" then 16 else 15,23)
	local selected,labels = {},{}
	local function illuminate()
		for i,bg in selected do
			local on = app.selection==i
			bg.Visible = on
			labels[i].TextColor3 = if on then UI.ivory else Color3.fromHex("ECF2FF")
		end
	end
	for i,name in Front.names do
		local row = UI.button(root,"",x,listY+step*(i-1),width,step-3,function()
			if app.state=="title" then app.selection=i;app:command("confirm","pointer") end
		end)
		local bg = UI.feather(UI.frame(row,0,0,width,step-3,Color3.fromHex("14285D"),0.24))
		for _,offset in {0,step-4} do UI.feather(UI.frame(bg,0,offset,width,1,gold,0.23)) end
		local label = UI.softText(UI.label(row,name,0,0,width,step-3,size,UI.ivory,true))
		for _,a in {-1,1} do
			local at = width/2+a*(utf8.len(name)*size*0.25+size*1.03)
			UI.icon(bg,"star",at-size*0.55,(step-3-size*1.1)/2,size*1.1,gold)
		end
		selected[i],labels[i] = bg,label
		row.MouseEnter:Connect(function()
			if app.controls.source=="key" and app.selection~=i then
				app.selection=i;illuminate()
			end
		end)
	end
	hud.select = illuminate
	illuminate()
	local function guide() app:command("guide","pointer") end
	if app.controls.source=="touch" then
		local hint=UI.button(root,"Riding controls",x,h-57,width,44,guide,nil,UI.ivory,15)
		UI.softText(hint)
	else
		local pad=app.controls.source=="pad"
		local start=if portrait then (w-272)/2 else x
		local hint=UI.button(root,"",start,h-55,272,38,guide)
		local right=0
		for _,s in {{"↑ ↓","Choose",22,61},{if pad then "A" else "ENTER","Ride",if pad then 18 else 42,43},{if pad then "X" else "TAB","Controls",if pad then 18 else 29,65}} do
			local cap=UI.frame(hint,right,11,s[3],16,UI.navy,0.67,3)
			UI.stroke(cap,UI.ivory,0.32)
			UI.softText(UI.label(cap,s[1],0,0,s[3],16,10,UI.ivory,true))
			UI.softText(UI.label(hint,s[2],right+s[3]+7,0,s[4],38,12,UI.white,true,"left"))
			right+=s[3]+s[4]+7
		end
	end
end

local rows = {
	{"W  /  S","RT  /  LT","Stick ↑ ↓","Pedal or brake. In the air, tilt the nose down or up."},
	{"A  /  D","LS  /  RS","Stick ← →","Steer, carve or whip the bike. Lean to balance a grind."},
	{"Shift","LB  /  B","Pump","Crouch down a slope. Stand up into the next rise."},
	{"Space","A","Hop","Tap for a hop. Hold to preload, then release to jump."},
	{"S + steer","LT + steer","Stick ↘","Slide. Straighten up and release the brake to boost."},
	{"J  /  LMB","X","Trick","Hold for a wheelie. Add a direction in the air for a trick."},
	{"K  /  RMB","Y","Spin","Spin left or right. Pull back or push forward to flip."},
	{"R  /  C","View  /  L3","Retry / View","Retry your run or switch the camera."},
	{"M  /  B  /  T","↑  /  RB  /  ↓","Grid / Edit / ½","Sandbox grid, spot editor and half speed."},
	{"P  /  H","←  /  R3","×","Return to the title or hide the display."},
}

function Front.guide(hud,app)
	local w,h = hud.w,hud.h
	local width,height = math.min(680,w-28),math.min(602,h-hud.safe-21)
	local source = if app.controls.source=="touch" then 3 elseif app.controls.source=="pad" then 2 else 1
	UI.frame(hud.root,0,0,w,h,Color3.fromHex("04112C"),0.41)
	local y = math.max(hud.safe,(h-height)/2)
	local p = UI.panel(hud.root,(w-width)/2,y,width,height)
	UI.label(p,"Riding controls",23,10,width-88,46,24,UI.ink,true,"left")
	local n = width<556
	local column = if n then 109 else 138
	local room = height-118
	local step = math.max(room/#rows,if n then 59 else 41)
	local list = UI.scroll(p,14,54,width-28,room,#rows*step)
	hud.scrollGuide = function(dir)
		local maxY = math.max(0,list.AbsoluteCanvasSize.Y-list.AbsoluteWindowSize.Y)
		local shift = dir*step*hud.scale.Scale*3
		list.CanvasPosition=Vector2.new(0,math.clamp(list.CanvasPosition.Y+shift,0,maxY))
	end
	for i,row in rows do
		local top = (i-1)*step
		UI.frame(list,4,top,width-45,1,UI.edge)
		local key = UI.label(list,row[source],6,top,column-24,step,14,UI.blue,true,"left")
		key.TextWrapped=true
		local description = if i==#rows and source==3 then "Leave a ride and return to the title." else row[4]
		local hint = UI.label(list,description,column-12,top,width-column-29,step,14,UI.ink,false,"left")
		hint.TextWrapped=true
	end
	local muted=app.audio.engine.muted
	UI.button(p,(if source==1 then "N    " else "")..(if muted then "Sound off" else "Sound on"),20,height-55,132,44,
		function() app:command("mute","pointer") end,UI.pale,UI.ink)
	UI.button(p,"Back",width-114,height-55,94,44,function() app:command("back","pointer") end,UI.blue,UI.white)
end

local function valleyResults(hud,app)
	local run = app.run
	local result,best = run.result,run.best
	local endless = run.mode=="endless"
	local w,h = hud.w,hud.h
	-- Keep the gatehouse shot visible beneath the same left-aligned type
	-- as the web results. The light at the end of the arch varies with yaw.
	local fade = UI.frame(hud.root,0,h-math.min(h,370),w,math.min(h,370),UI.navy,0.12)
	local gradient = Instance.new("UIGradient")
	gradient.Rotation,gradient.Transparency,gradient.Parent = 90,NumberSequence.new(1,0),fade
	local x = math.min(42,math.floor(w*0.06))
	local y = h-(if h>480 then 84 else 65)
	local touch,pad = hud.source=="touch",hud.source=="pad"
	local function action(left,label,command,key,width)
		local function activate() app:command(command,"pointer") end
		if touch then
			UI.button(hud.root,label,left,y,width,48,activate,UI.ivory,UI.navy,16)
			return
		end
		local button=UI.button(hud.root,"",left,y,width,46,activate)
		local span=if key=="ENTER" then 51 else 23
		local cap=UI.frame(button,0,13,span,20,UI.navy,0.67,3)
		UI.stroke(cap,UI.ivory,0.32)
		UI.softText(UI.label(cap,key,0,0,span,20,11,UI.ivory,true))
		local text=UI.softText(UI.label(button,label,span+8,0,width-span-8,46,14,UI.white,true,"left"))
		button.MouseEnter:Connect(function() text.TextColor3=gold end)
		button.MouseLeave:Connect(function() text.TextColor3=UI.white end)
	end
	local primary=if pad then 119 else 148
	action(x,"Ride again","restart",if pad then "A" else "ENTER",primary)
	action(x+primary+14,"Modes","back",if pad then "B" else "P",108)
	y-=5
	local function row(label,ink)
		y-=24
		UI.softText(UI.label(hud.root,label,x,y,w-2*x,24,18,ink or UI.white,false,"left"))
	end
	if endless then
		row("best "..math.round(result.best).." m")
		row(math.round(result.distance).." m · score "..math.round(result.score))
	else
		local lilac=Color3.fromHex("cdc6fa")
		if run.banked then row("session best",lilac) end
		if result.medal then row(string.lower(result.medal).." medal",lilac) end
		row("score "..math.round(result.score)..(if best.flowScore then " · best "..math.round(best.flowScore) else ""))
		row("time "..UI.clock(result.time)..(if best.timeAttack then " · best "..UI.clock(best.timeAttack) else ""))
	end
	local title=if endless then "T H E   W I N D   D I E D" elseif run.mode=="flowScore" then "F L O W   S C O R E" else "G A T E H O U S E"
	UI.softText(UI.label(hud.root,title,x,y-43,w-2*x,34,if w<475 then 23 else 27,UI.white,false,"left"))
end

function Front.results(hud,app)
	local run = app.run
	if run.route~="park" then return valleyResults(hud,app) end
	local w,h = hud.w,hud.h
	UI.frame(hud.root,0,0,w,h,Color3.fromHex("051335"),0.42)
	local width = math.min(485,w-24)
	local p = UI.frame(hud.root,(w-width)/2,(h-366)/2,width,366,UI.navy,0.05,14)
	UI.stroke(p,gold,0.42)
	local name = require(game.ReplicatedStorage.Engine.world.course.park).stations[run.line+1].name
	UI.label(p,string.upper(name),8,22,width-16,29,16,gold,true)
	UI.label(p,UI.clock(run.result.time),0,66,width,60,55,UI.ivory,true)
	UI.label(p,if run.mixed then "Free ride · crossed lanes" elseif run.banked then "Session best" else "Run complete",0,133,width,28,16,gold)
	local details = {{math.round(run.s.score),"SCORE"},{math.round(run.peak*3.6).." km/h","PEAK SPEED"},{string.format("%.1f s",run.air),"AIRTIME"}}
	for i,d in details do
		UI.label(p,tostring(d[1]),(i-1)*width/3,193,width/3,32,21,UI.white,true)
		UI.label(p,d[2],(i-1)*width/3,228,width/3,23,11,UI.edge,true)
	end
	UI.button(p,"Downhill courses",16,288,width/2-24,50,
		function() app:command("back","pointer") end,UI.paper,UI.navy)
	UI.button(p,"Ride again",width/2+8,288,width/2-24,50,function() app:command("restart","pointer") end,UI.gold,UI.navy)
end
return Front
