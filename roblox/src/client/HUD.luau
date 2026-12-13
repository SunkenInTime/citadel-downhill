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
	local y = if touch then hud.safe+22 else h-82
	local clock = UI.softText(UI.label(hud.root,"",34,y,230,37,24,UI.white,true,"left"))
	local flow = UI.frame(hud.root,34,y+40,118,3,UI.white,0.66)
	local meter = UI.frame(flow,0,0,0,3,UI.gold)
	local score = UI.softText(UI.label(hud.root,"",34,y-32,245,31,18,UI.white,true,"left"))
	local line = UI.softText(UI.label(hud.root,"",w-308,hud.safe+6,272,38,24,UI.ivory,true,"right"))
	local split = UI.softText(UI.label(hud.root,"",w/2-180,hud.safe,360,28,17,UI.ivory,true))
	if touch then
		for i,cmd in {"pause","camera","restart"} do
			local key = if cmd=="camera" then "camera" elseif cmd=="restart" then "retry" else "close"
			local b = UI.button(hud.root,"",w-57*i,13,45,41,function() app:command(cmd,"pointer") end,UI.navy)
			b.BackgroundTransparency=0.31
			UI.icon(b,key,12,10,21,UI.white)
		end
	end
	return function()
		local s = run.s
		clock.Text = if run.mode=="endless" then math.floor(s.distance).." m" else UI.clock(s.runTime)
		meter.Size = UDim2.fromScale(math.clamp(s.flow/100,0,1),1)
		meter.BackgroundColor3 = if s.tier>=3 then UI.green else UI.gold
		score.Text = if run.mode=="flowScore" then math.round(s.score).."  pts" else ""
		line.Text = if s.line.open then string.format("%d   line ×%.1f",math.round(s.line.total),s.line.mult) else ""
		local ghost = run.pb
		local frame = ghost and ghost[math.floor(s.runTime*30)+1]
		split.Text = if frame and app.showGhost and s.runTime>1 then string.format("%+.1f m  vs best",frame.z-s.z) else ""
	end
end

local function result(run,source)
	local s=run.s
	local trick = s.trick
	if s.mode=="air" then
		local chip = table.concat(trick.done,"   ·   ")
		local function add(str) chip..=(if chip~="" then "   ·   " else "")..str end
		if trick.name then add(trick.name) end
		if math.abs(trick.yaw)>0.49 then add(math.round(math.abs(math.deg(trick.yaw))).."°") end
		if math.abs(trick.pitch)>0.49 then add(if trick.pitch>0 then "Backflip" else "Frontflip") end
		if chip~="" then return chip end
		if s.airT>0.16 and run.mode~="park" and s.runTime<30 then
			return if source=="pad" then "X   Trick     Y   Spin or flip   +   Direction"
				elseif source=="touch" then "Trick or spin    +    Stick direction" else "J   Trick     K   Spin or flip   +   Direction"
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
	local controls = if touch then InputDisplay.mobile(hud,app) else InputDisplay.desktop(hud,app)
	local status = if practice then PracticeDisplay.new(hud,app) else descent(hud,app)
	local bottom = if practice then (if touch and w<818 then 377 else 121) elseif touch then 207 else 72
	local chips = UI.frame(hud.root,w/2-158,h-bottom,316,36,UI.navy,0.18,18)
	local text = UI.label(chips,"",11,1,294,32,14,UI.ivory,true)
	text.TextScaled = true
	Instance.new("UITextSizeConstraint",text).MaxTextSize=15
	local charge = UI.frame(chips,58,31,200,2,UI.green)
	local p = UI.frame(hud.root,w/2-206,math.max(hud.safe+20,math.round(h*0.26)),412,41,UI.navy,0.09,9)
	local notice = UI.label(p,"",14,0,384,41,16,UI.white,true)
	notice.TextScaled=true
	Instance.new("UITextSizeConstraint",notice).MaxTextSize=16
	local feedback = app.feedback
	local previous
	return function(view)
		controls()
		status(view)
		local label,value = result(run,app.controls.source)
		chips.Visible=label~=nil
		if label then
			text.Text=label
			charge.Visible=value~=nil
			if value then charge.Size=UDim2.fromOffset(math.clamp(value,0,1)*200,2) end
		end
		local visible = run.t<feedback.deadline and feedback.message~=""
		p.Visible=visible
		if visible then
			if previous~=feedback.message then
				previous = feedback.message
				local width = math.min(w-23,math.clamp(utf8.len(previous)*9.5+45,135,512))
				p.Size = UDim2.fromOffset(width,41)
				p.Position = UDim2.fromOffset((w-width)/2,math.max(hud.safe+20,h*0.24))
				notice.Size=UDim2.fromOffset(width-28,41)
				notice.Text=previous
			end
			notice.TextColor3=if feedback.miss then UI.red else UI.ivory
		end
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
	self.w,self.h,self.safe=UI.resize(self.canvas,self.scale,self.size)
	self.root=UI.frame(self.canvas,0,0,self.w,self.h)
	self.refresh,self.select,self.progress = nil,nil,nil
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
