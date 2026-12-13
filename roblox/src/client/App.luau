local RunService = game:GetService("RunService")
local GuiService = game:GetService("GuiService")
local StarterGui = game:GetService("StarterGui")
local Run = require(script.Parent.Run)
local Crew = require(script.Parent.Crew)
local Audio = require(script.Parent.Audio)
local Feedback = require(script.Parent.Feedback)
local Controls = require(script.Parent.Controls)
local Scene = require(script.Parent.Scene)
local Front = require(script.Parent.Front)
local HUD = require(script.Parent.HUD)
local Sandbox = require(script.Parent.Sandbox)
local UI = require(script.Parent.UI)
local App = {}
App.__index=App

function App.new()
	local self=setmetatable({
		run=Run.new(),scene=Scene.new(),hud=HUD.new(),state="boot",selection=1,
		showGhost=true,hide=false,statsClock=0,frames=0,
	},App)
	self.audio=Audio.new()
	self.feedback=Feedback.new(self.run)
	self.feedback.onEffect=function(e,s)
		local scene=self.scene
		self.audio.engine:onEvent(e)
		if self.run.mode=="park" then return end
		if e.type=="bell" and scene.flocks then
			scene.flocks.flock:bell()
			self.audio.engine:birdFlush(0.4)
		end
		if scene.spray then scene.spray.system:event(e,s,self.run.director) end
		if e.type=="land" and scene.meadow then
			scene.meadow:land(s,self.run.t,math.min(1,0.3+e.impact/12))
		end
	end
	self.controls=Controls.new(function(name,source,key)
		return self:command(name,source,key)
	end,function() return self.state=="ride" end)
	self.panel=Sandbox.new(self)
	self.crew=Crew.new(self)
	return self
end

function App:setState(nextState)
	self.state=nextState
	self.controls:reset()
	self.hud:render(self)
end

function App:resume()
	self:setState(if self.run.done then "results" else "ride")
end

function App:fail(problem)
	warn("[Citadel] "..tostring(problem))
	self.state="error"
	local h=self.hud
	h.gui:SetAttribute("State","error")
	local cover=UI.frame(h.canvas,0,0,h.w,h.h,UI.navy)
	UI.label(cover,"Unable to load the ride",0,h.h*0.43,h.w,45,26,UI.ivory,true)
	UI.label(cover,"Restart Play in Studio. See Output for the cause.",0,h.h*0.43+53,h.w,33,16,UI.white)
end

function App:start(mode,route,index)
	if self.state=="loading" then return end
	local run=self.run
	local function progress(value,description)
		self.loaded=value
		self.hud.progress(value,description)
	end
	local function build()
		self.hide=false
		self.crew:leave(mode)
		self.audio:reset()
		self:setState("loading")
		local first=os.clock()
		progress(0.04,if mode=="endless" then "Carving today’s route" else "Preparing the course")
		task.wait()
		run:load(mode,route,index)
		self.scene:load(run,progress)
		if mode=="title" then UI.prepare() end
		self:setState(if mode=="title" then "title" else "ride")
		self.hud.gui:SetAttribute("LoadSeconds",os.clock()-first)
		self.crew:enter()
		self.hud:update(self,workspace.CurrentCamera)
	end
	task.spawn(function()
		local ok,problem=xpcall(build,debug.traceback)
		if not ok then self:fail(problem) end
	end)
end

local padShortcuts={DPadUp="grid",DPadDown="slow",DPadLeft="pause",DPadRight="next"}

function App:command(name,source,key)
	local state,run = self.state,self.run
	if name=="mute" then
		self.audio:mute(not self.audio.engine.muted)
		if state=="guide" then self.hud:render(self)
		elseif state=="ride" then self.feedback:show(if self.audio.engine.muted then "Sound off" else "Sound on") end
	elseif name=="crew" and (state=="title" or state=="ride" or state=="crew") then
		self.crew:toggle()
	elseif state=="crew" then
		self.crew:action(name,key)
	elseif state=="title" then
		if name=="up" or name=="down" then
			self.selection=(self.selection-1+(if name=="up" then -1 else 1))%#Front.modes+1
			self.hud.select()
		elseif name=="guide" or name=="trick" then
			self.beforeGuide=state
			self:setState("guide")
		elseif name=="confirm" or name=="light" then
			self:start(Front.modes[self.selection],"yard")
		end
	elseif state=="guide" then
		if name=="up" or name=="down" then
			self.hud.scrollGuide(if name=="up" then -1 else 1)
		else self:setState(self.beforeGuide) end
	elseif state=="map" then
		self.panel:action(name,source,key)
	elseif state=="results" then
		if name=="back" or name=="pause" or name=="backToGate" or key=="ButtonB" then
			if run.mode=="park" then self.panel:open("park") else self:start("title") end
		elseif name=="restart" or name=="light" or name=="confirm" then
			self:start(run.mode,run.route)
		end
	elseif state=="ride" then
		if key=="stick" then return true end
		local practice=run.mode=="park"
		if source=="pad" then name=padShortcuts[key] or name end
		if self.crew.waiting then
			if name=="pause" or name=="restart" or name=="back" then self.crew:cancel();return true end
			if name~="up" and name~="down" and name~="left" and name~="right" and name~="heavy" and name~="light" then return true end
		end
		if name=="pause" then
			self:start("title")
		elseif name=="guide" then
			self.beforeGuide=state
			self:setState("guide")
		elseif practice and (name=="edit" or name=="grid" or name=="lines") then
			local target = if run.route=="yard" and self.feedback.last then self.feedback.last.index else run.spot
			if name=="edit" then self.panel:open("edit",target)
			elseif name=="lines" then self.panel:open("park")
			else self.panel:open("yard",target) end
		elseif practice and (name=="previous" or name=="next") then
			local id = if run.route=="yard" then run.spot else run.line
			self:start("park",run.route,(id+(if name=="previous" then -1 else 1))%30)
		elseif name=="restart" then
			if run.mode=="endless" and run.course.hf.rowLo>0 or math.abs(run.s.z-run.course.start.z)>65 or run.route=="yard" and not self.scene.ghost then
				self:start(run.mode,run.route)
			else
				run:reset()
				self.controls:clearEdges()
			end
		elseif name=="backToGate" then run:rewind()
		elseif name=="camera" then
			if practice then run.side=not run.side else run.classic=not run.classic end
			self.hud:render(self)
		elseif practice and name=="slow" then
			run.slow=not run.slow
			self.hud:render(self)
		elseif name=="ghost" then
			self.showGhost=not self.showGhost
			self.feedback:show(if self.showGhost then "Ghost on" else "Ghost off")
		elseif name=="hud" then
			self.hide=not self.hide
			self.hud.root.Visible=not self.hide
		else return false end
	end
	return true
end

function App:frame(elapsed)
	if self.state=="error" or self.state=="boot" then return end
	if self.state=="loading" then
		-- Studio may attach its viewport several frames after LocalScripts
		-- begin. Keep the loading screen sized correctly while streaming.
		local view=workspace.CurrentCamera
		if view and self.hud.size~=view.ViewportSize then
			self.hud:render(self)
			self.hud.progress(self.loaded or 0,"Preparing the course")
		end
		return
	end
	local view,run = workspace.CurrentCamera,self.run
	if (self.state=="ride" or self.state=="title") and not GuiService.MenuIsOpen and self.crew:canAdvance() then
		local dt=run:advance(elapsed,self.controls)
		if run.mode~="park" and run.mode~="title" then self.feedback.indicator:update(run.s,dt,false) end
		run:camera(view,dt)
		self.scene:draw(run,dt,view,self.showGhost)
		if run.done then self:setState("results") end
	end
	self.audio:update(run,self.state=="ride" and not GuiService.MenuIsOpen and not self.crew.waiting,elapsed)
	self.crew:update(elapsed)
	self.hud:update(self,view)
	self.crew.rivals:labels(view,run.draw,if self.state=="ride" and not self.hide then self.hud else nil)
	self.frames+=1
	self.statsClock+=elapsed
	if self.statsClock>=0.5 then
		local gui,s=self.hud.gui,run.s
		gui:SetAttribute("FPS",self.frames/self.statsClock)
		gui:SetAttribute("Speed",s.speed)
		gui:SetAttribute("ModeTime",s.runTime)
		gui:SetAttribute("Riding",s.mode)
		gui:SetAttribute("Distance",s.distance)
		gui:SetAttribute("View",view.FieldOfView)
		gui:SetAttribute("Location",Vector3.new(s.x,s.y,s.z))
		self.statsClock,self.frames=0,0
	end
end

function App:launch()
	StarterGui:SetCoreGuiEnabled(Enum.CoreGuiType.PlayerList,false)
	StarterGui:SetCoreGuiEnabled(Enum.CoreGuiType.Backpack,false)
	local players=game:GetService("Players")
	local wasEnabled=false
	local function chatEnabled()
		local enabled=#players:GetPlayers()>1
		StarterGui:SetCoreGuiEnabled(Enum.CoreGuiType.Chat,enabled)
		-- Leave the chat button available in multiplayer. Start collapsed
		-- so system hints don't cover the sandbox's first row of controls.
		if enabled and not wasEnabled then
			task.defer(function()
				for _=1,12 do
					if pcall(StarterGui.SetCore,StarterGui,"ChatActive",false) then break end
					task.wait(0.3)
				end
			end)
		end
		wasEnabled=enabled
	end
	players.PlayerAdded:Connect(chatEnabled)
	players.PlayerRemoving:Connect(function() task.defer(chatEnabled) end)
	chatEnabled()
	local chat = game:GetService("TextChatService").ChatWindowConfiguration
	chat.VerticalAlignment=Enum.VerticalAlignment.Center
	chat.WidthScale=0.65
	chat.HeightScale=0.5
	GuiService.TouchControlsEnabled=false
	RunService:BindToRenderStep("CitadelRide",Enum.RenderPriority.Camera.Value+1,function(elapsed)
		local ok,problem=xpcall(self.frame,debug.traceback,self,elapsed)
		if not ok then self:fail(problem) end
	end)
	while not workspace.CurrentCamera or workspace.CurrentCamera.ViewportSize.X<2 do RunService.PreRender:Wait() end
	self:start("title")
end

return App
