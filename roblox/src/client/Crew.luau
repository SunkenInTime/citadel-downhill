local Players=game:GetService("Players")
local race=game:GetService("ReplicatedStorage"):WaitForChild("Race")
local Ride=require(race.Ride)
local Pose=require(race.Pose)
local Rivals=require(script.Parent.Rivals)
local Crew={}
Crew.__index=Crew

-- A visitor can inspect, ride and edit a private copy of a friend's course.
-- Restore their own grid and attempt ghosts when they return to the title.
local function switchGrid(run,visit)
	local keys={"grid","layout","isolated","solo","speed","spot","jumps","attempts"}
	if visit then
		if not run.homeGrid then
			run.homeGrid={}
			for _,k in keys do run.homeGrid[k]=run[k] end
		end
		run.grid,run.isolated=nil,nil
		run.layout,run.solo,run.speed=visit.layout,visit.solo,visit.speed
		run.attempts,run.jumps={},{}
	elseif run.homeGrid then
		for _,k in keys do run[k]=run.homeGrid[k] end
		run.homeGrid=nil
	end
end

function Crew.new(app)
	local self=setmetatable({app=app,rivals=Rivals.new(app.scene.root),serial=0,option=1},Crew)
	local function changed()
		self.dirty=true
		if self.waiting and #Players:GetPlayers()<2 then self:cancel() end
	end
	local function track(p)
		if p~=Players.LocalPlayer then
			for _,key in {"RideCourse","RideStart","LinedUp"} do
				p:GetAttributeChangedSignal(key):Connect(changed)
			end
		end
		changed()
	end
	Players.PlayerAdded:Connect(track)
	Players.PlayerRemoving:Connect(function() task.defer(changed) end)
	for _,p in Players:GetPlayers() do track(p) end
	task.spawn(function()
		local lobby=race:WaitForChild("Lobby")
		local stream=race:WaitForChild("Stream")
		self.lobby,self.stream=lobby,stream
		lobby.OnClientEvent:Connect(function(action,a,b)
			if action=="entered" and a==self.serial then
				self.connected=b~=nil
				if self.waiting then lobby:FireServer("queue",self.serial) end
			elseif action=="go" and a==self.serial and self.waiting then
				self.start=b
			elseif app.state=="crew" and self.joining then
				if action=="visit" then self:visit(a,b)
				elseif action=="away" then
					self.joining=nil
					self.message="That rider left the course."
					self.dirty=true
				end
			end
		end)
		stream.OnClientEvent:Connect(function(serial,peer,stamp,packet)
			if serial==self.serial and self.connected then self.rivals:receive(peer,stamp,packet) end
		end)
		self.dirty=true
		if self.serial>0 and app.state~="loading" then self:enter() end
	end)
	return self
end

function Crew:visit(data,ready)
	local ride=Ride.unpack(data)
	if not ride then return end
	local run=self.app.run
	self.joining=nil
	if ride.course=="yard" then
		if data~=Ride.pack(run) then switchGrid(run,ride) end
	else switchGrid(run) end
	if ride.seed then run.seed=ride.seed end
	local practice=ride.course=="yard" or ride.course=="park"
	self.nextQueue=ready
	if ready then run.slow=false end
	self.app:start(if practice then "park" else ride.course,ride.course,ride.index)
end

function Crew:cancel()
	if self.waiting and self.lobby then self.lobby:FireServer("cancel") end
	self.waiting,self.start,self.goUntil=false,nil,nil
end

function Crew:leave(mode)
	self:cancel()
	if mode=="title" then switchGrid(self.app.run) end
	self.rivals:clear()
	self.serial+=1
	self.connected,self.waiting,self.nextQueue=false,self.nextQueue==true,false
	self.sent,self.sequence,self.lastEnter=0,0,os.clock()
end

function Crew:enter()
	if not self.lobby then return end
	self.lastEnter=os.clock()
	self.lobby:FireServer("enter",Ride.pack(self.app.run),self.serial)
end

function Crew:canAdvance()
	if not self.waiting then return true end
	if not self.start or workspace:GetServerTimeNow()<self.start then return false end
	self.goUntil=self.start+0.75
	self.waiting=false
	self.app.controls:clearEdges()
	return true
end

function Crew:update(elapsed)
	local app=self.app
	if self.joining and os.clock()-self.joining>4 then
		self.joining=nil
		self.message="No reply yet. Try joining again."
		self.dirty=true
	end
	if self.dirty then
		self.dirty=false
		if app.state=="crew" or app.state=="title" or app.state=="ride" then app.hud:render(app) end
	end
	if app.state~="ride" then return end
	if not self.connected and os.clock()-self.lastEnter>2 then self:enter() end
	if self.countdown then self.countdown() end
	if not self.connected or #Players:GetPlayers()<2 then
		if #self.rivals.candidates>0 then self.rivals:clear() end
		return
	end
	local now=workspace:GetServerTimeNow()
	local s=app.run.draw
	if now>=self.sent then
		self.sequence+=1
		self.stream:FireServer(self.serial,self.sequence,Pose.pack(s))
		self.sent=now+Pose.interval
	end
	self.rivals:draw(s,elapsed,now,app.run.course,app.run.mode=="park")
end

function Crew:toggle()
	local app=self.app
	if self.waiting then self:cancel();return end
	if app.state=="crew" then
		self.joining=nil
		app:setState(self.before)
	elseif self.lobby and (#Players:GetPlayers()>1 or app.run.homeGrid) then
		self.before,self.option,self.message=app.state,1,nil
		app.hide=false
		app:setState("crew")
	end
end

function Crew:choose(item)
	if self.joining then return end
	local app=self.app
	if item=="close" then self:toggle()
	elseif item=="mine" then
		switchGrid(app.run)
		app:start("park","yard")
	elseif item=="ready" then
		self.nextQueue=true
		app.run.slow=false
		app:start(app.run.mode,app.run.route)
	else
		self.joining=os.clock()
		self.message="Joining "..item.DisplayName.."…"
		self.dirty=true
		self.lobby:FireServer("join",item)
	end
end

function Crew:action(name,key)
	if name=="back" or name=="pause" or name=="backToGate" or key=="ButtonB" then self:toggle()
	elseif name=="up" or name=="down" then
		self.option=(self.option-1+(if name=="up" then -1 else 1))%#self.actions+1
		self.app.hud:render(self.app)
	elseif name=="confirm" or name=="light" then self:choose(self.actions[self.option]) end
end

return Crew
