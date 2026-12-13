local CrewPanel=require(script.Parent.CrewPanel)
local Front = require(script.Parent.Front)
local PracticeDisplay = require(script.Parent.PracticeDisplay)
local InputDisplay = require(script.Parent.InputDisplay)
local UI = require(script.Parent.UI)
local HUD = {}
HUD.__index = HUD

local function descent(hud,app)
	local run,w,h = app.run,hud.w,hud.h
	local touch = app.controls.source=="touch"
	local y = if touch then hud.safe+10 else h-78
	local clock = UI.softText(UI.label(hud.root,"",40,y,218,37,if touch then 24 else math.clamp(math.round(0.02*w),21,34),UI.white,true,"left"))
	local flow = UI.frame(hud.root,40,y+42,120,2,UI.white,0.66)
	local meter = UI.frame(flow,0,0,0,2,UI.gold)
	for n=1,3 do UI.frame(flow,30*n,-3,1,8,UI.white,0.4) end
	local score = UI.softText(UI.label(hud.root,"",40,if touch then y+52 else y-32,216,31,18,UI.white,true,"left"))
	local lineY = if touch then y else h-92
	local line = UI.softText(UI.label(hud.root,"",w-244,lineY,204,34,28,UI.white,true,"right"))
	local multiplier = UI.softText(UI.label(hud.root,"",w-244,lineY+33,204,18,14,UI.white,true,"right"))
	local split = UI.softText(UI.label(hud.root,"",if touch then w/2-100 else 40,y,200,37,15,Color3.fromHex("DDD8FF"),true,if touch then nil else "left"))
	if touch then
		for i,cmd in {"pause","camera","restart"} do
			local key = if cmd=="camera" then "camera" elseif cmd=="restart" then "retry" else "close"
			local b = UI.button(hud.root,"",w-62*i,9,51,51,function() app:command(cmd,"pointer") end,UI.navy)
			b.BackgroundTransparency=0.31
			UI.icon(b,key,14,14,23,UI.white)
		end
	end
	local prompt=UI.softText(UI.label(hud.root,"",w*0.5-155,h-70,310,19,15,UI.white,true))
	local underline=UI.frame(prompt,0,22,0,1,UI.white,0.2)
	local lastOpen = -math.huge
	return function()
		local s = run.s
		local key = if run.result then nil else run:prompt()
		prompt.Visible = key~=nil and not touch and s.mode~="grind" and s.mode~="wall" and not s.manual
		if prompt.Visible then
			local pad = hud.source=="pad"
			prompt.Text = if key=="up" then (if pad then "hold RT to pedal" else "hold w to pedal")
				else (if pad then "hold LB" else "hold shift")
			local span = prompt.TextBounds.X+3
			underline.Position=UDim2.fromOffset((310-span)*0.5,22)
			underline.Size=UDim2.fromOffset(span,1)
		end
		clock.Text = if run.mode=="endless" then math.round(s.distance).." m" else UI.clock(s.runTime)
		if not touch then split.Position=UDim2.fromOffset(52+clock.TextBounds.X,y) end
		meter.Size = UDim2.fromScale(math.clamp(s.flow/100,0,1),1)
		score.Text = if run.mode=="flowScore" then math.round(if run.result then run.result.score else s.score).."  pts" else ""
		if s.line.open then
			lastOpen = s.runTime
			line.Text = tostring(math.round(s.line.total))
			multiplier.Text = string.format("L I N E  ×%.1f",s.line.mult)
		end
		local age = s.runTime-lastOpen
		line.Visible = run.result==nil and age>=0 and age<1.5
		multiplier.Visible = line.Visible
		line.TextTransparency=math.clamp((age-1.1)/0.4,0,1)
		multiplier.TextTransparency=math.max(line.TextTransparency,0.15)
		local ghost = if run.result then nil else run.ghost
		local frame = ghost and ghost[math.floor(s.runTime*30)+1]
		local mark=app.feedback.split
		if mark and s.runTime-mark<2 then
			split.Text=app.feedback.zone.." "..UI.clock(mark)
		else
			split.Text=if frame and app.showGhost and s.runTime>1 then string.format("%+.1f m  vs best",frame.z-s.z) else ""
		end
	end
end

local function result(run,source,feedback)
	local s=run.s
	local trick = s.trick
	if s.mode=="air" then
		local chip = table.concat(trick.done,"   ·   ")
		local function add(str) chip..=(if chip~="" then "   ·   " else "")..str end
		if trick.name then add(trick.name) end
		if math.abs(trick.yaw)>0.49 then add(math.round(math.abs(math.deg(trick.yaw))).."°") end
		if math.abs(trick.pitch)>0.49 then add(if trick.pitch>0 then "Backflip" else "Frontflip") end
		if chip~="" then return chip end
		if s.airT>0.15 and run.mode~="park" and feedback.landings<2 then
			return if source=="pad" then "X   Trick     Y   Spin or flip   +   Direction"
				elseif source=="touch" then "Trick or spin    +    Stick direction" else "LMB   trick    ·    RMB   spin / flip    ·    + a direction"
		end
	elseif s.mode=="grind" then
		if s.railSlideCharge>0 then return "RAIL SLIDE",s.railSlideCharge end
		return if s.manual then "RAIL MANUAL" else "GRIND"
	elseif s.mode=="wall" then return "WALL RIDE",s.wallGrip
	elseif s.drifting then return "DRIFT",s.driftCharge
	elseif s.manual then return if run.mode=="park" then "WHEELIE" else "MANUAL" end
end

local function ride(hud,app)
	local w,h,run = hud.w,hud.h,app.run
	local touch = app.controls.source=="touch"
	local practice = run.mode=="park"
	if not practice then
		local depth = math.min(h*0.19,155)
		local shade = UI.frame(hud.root,0,h-depth,w,depth,Color3.fromHex("081435"))
		local fade = Instance.new("UIGradient")
		fade.Transparency=NumberSequence.new(1,0.63)
		fade.Rotation=90
		fade.Parent=shade
	end
	local controls = if touch then InputDisplay.mobile(hud,app) else InputDisplay.desktop(hud,app)
	local status = if practice then PracticeDisplay.new(hud,app) else descent(hud,app)
	local bottom = if practice then (if touch and w<818 and h>=640 then 345 else 130) elseif touch then 207 else 115
	local chips = UI.frame(hud.root,w/2-158,h-bottom,316,36,if practice then UI.navy else nil,0.18,18)
	local text = UI.label(chips,"",if practice then 11 else -30,1,if practice then 294 else 376,32,16,UI.white,true)
	if not practice then UI.softText(text) end
	text.TextScaled = true
	Instance.new("UITextSizeConstraint",text).MaxTextSize=if practice then 15 else 16
	local track = UI.frame(chips,94,33,128,2,UI.white,0.68)
	local charge = UI.frame(track,0,0,0,2,UI.green)
	local toastY = if practice then math.max(hud.safe+20,h*0.24) else h-bottom-42
	local p = UI.frame(hud.root,w/2-206,toastY,412,41,if practice then UI.navy else nil,0.09,9)
	local notice = UI.label(p,"",14,0,384,41,16,UI.white,true)
	if not practice then
		UI.softText(notice)
		UI.feather(UI.frame(p,0,36,1,1,UI.white,0.4)).Size = UDim2.new(1,0,0,1)
	end
	notice.TextScaled=true
	Instance.new("UITextSizeConstraint",notice).MaxTextSize=16
	local feedback = app.feedback
	local previous
	return function(view)
		controls()
		local label,value = result(run,app.controls.source,feedback)
		chips.Visible=label~=nil
		if label then
			text.Text=label
			track.Visible=value~=nil or (not practice and (label=="MANUAL" or label=="WALL RIDE"))
			if track.Visible then
				charge.Size=UDim2.fromScale(math.clamp(value or 0,0,1),1)
				charge.BackgroundColor3=if (value or 0)>=1 then UI.gold else UI.green
			end
		end
		local visible = run.t<feedback.deadline and feedback.message~=""
		p.Visible=visible
		if visible then
			if previous~=feedback.message then
				previous = feedback.message
				local width = math.min(w-23,math.clamp(utf8.len(previous)*9.5+45,135,512))
				p.Size = UDim2.fromOffset(width,41)
				p.Position = UDim2.fromOffset((w-width)/2,toastY)
				notice.Size=UDim2.fromOffset(width-28,41)
				notice.Text=if practice then previous else string.upper(previous)
			end
			notice.TextColor3=if feedback.miss then UI.red else UI.ivory
		end
		status(view,if visible then p else nil)
	end
end

function HUD.new()
	local gui,canvas,scale=UI.screen()
	return setmetatable({gui=gui,canvas=canvas,scale=scale,bindings={}},HUD)
end

function HUD:render(app)
	local view = workspace.CurrentCamera
	self.size,self.source = view.ViewportSize,app.controls.source
	for _,connection in self.bindings do connection:Disconnect() end
	table.clear(self.bindings)
	if self.root then self.root:Destroy() end
	-- Rebuilding detaches touch movement and release handlers, for
	-- example when the camera changes with the left thumb still down.
	app.controls.touch=Vector2.zero
	if self.source=="touch" then app.hide=false end
	self.w,self.h,self.safe=UI.resize(self.canvas,self.scale,self.size,self.source=="touch",app.state=="ride")
	self.root=UI.frame(self.canvas,0,0,self.w,self.h)
	self.refresh,self.select,self.progress,self.scrollGuide = nil,nil,nil,nil
	if app.state=="ride" then
		self.refresh=ride(self,app)
		self.root.Visible=not app.hide
	elseif app.state=="map" then app.panel:render(self)
	elseif app.state=="crew" then CrewPanel.render(self,app)
	else Front[app.state](self,app) end
	if app.state=="ride" or app.state=="title" then CrewPanel.shortcut(self,app) end
	self.gui:SetAttribute("State",app.state)
	self.gui:SetAttribute("Mode",app.run.mode or "loading")
	self.gui:SetAttribute("Route",app.run.route)
end

function HUD:update(app,view)
	if self.size~=view.ViewportSize or self.source~=app.controls.source then self:render(app) end
	if self.refresh and not app.hide then self.refresh(view) end
end

return HUD
