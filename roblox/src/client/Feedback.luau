local E = game:GetService("ReplicatedStorage").Engine
local new = require(E.lualib_bundle).__TS__New
local shared = require(E.ui.Hud)
local Units = require(script.Parent.Units)
local coach = require(E.ui.PracticeCoach)
local yard = require(E.world.course.yard)
local runs = require(E.world.course.park)
local surfaces = require(E.sim.surfaces)
local Feedback = {}
Feedback.__index = Feedback

local reasons = {
	trick="Unfinished rotation · release earlier", slam="Hard impact · match the landing slope",
	sketchy="Nose too steep · level the bike", wall="Hit the wall · approach at a shallower angle",
	bounds="Outside the riding area", parapet="Hit the ledge · hop onto the blue top",
	pier="Caught the bridge · hop before the edge", cairn="Hit a block · steer around it or hop",
	gate="Clipped a post · aim between the green bands", Pylon="Clipped a tower · aim between the pair",
	watchman="Clipped a tower · aim between the pair", under="Below the course",
}
local labels = {
	latch="Grinding",wallStart="Wall ride",railTransfer="Rail transfer",thread="Near miss",
	driftHop="Slide hop",rhythm="In rhythm",bonk="Bonk",lineLost="Line lost",
}

function Feedback.new(gameRun)
	local self = setmetatable({run=gameRun,indicator=new(shared.Indicator),floating={}},Feedback)
	gameRun.onNotice = function(text,bad) self:show(text,bad) end
	gameRun.onEvent = function(e,s) self:event(e,s) end
	gameRun.onReset = function() self:reset() end
	gameRun.onTick = function(s) self:tick(s) end
	self:reset()
	return self
end

function Feedback:reset()
	self.readout,self.message,self.trick,self.deadline = "","","",0
	self.braking,self.braked,self.last,self.trickTime = nil,nil,nil,nil
	self.zone,self.split=nil,nil
	self.indicator:resetRide()
	table.clear(self.floating)
end

function Feedback:show(text,bad)
	self.message,self.miss = text,bad==true
	self.deadline = self.run.t+(if bad then 2.45 else 1.7)
end

function Feedback:measure(spot,s)
	local zone = spot.zone
	local dz,dx = zone.z-s.z,math.abs(s.x-spot.x)
	local hit = math.abs(dz)<=zone.length/2 and dx<=4
	local brake = spot.piece=="brake"
	local action = if brake then (if dz>0 then "brake earlier" else "brake later")
		else (if dz>0 then "approach slower" else "try a faster run-up")
	local where = if dx>4 then "Off to the side" else string.format("%.1f m %s",math.abs(dz),if dz>0 then "long" else "short")
	self.readout = if hit then string.format("From center  %.1f m",math.sqrt(dx*dx+dz*dz)) else where
	self:show(if hit then "In the box" else where.." · "..(if dx>4 then "stay centered" else action),not hit)
end

-- Two brief calls beside the rider. Landing grades, trick chains and
-- slide payouts have their own place below the bike.
function Feedback:callout(s,text,quiet)
	local view=workspace.CurrentCamera
	local p=view:WorldToViewportPoint(Vector3.new(s.x,s.y+1.2,s.z)*Units.studs)
	local size=view.ViewportSize
	if #self.floating>=2 then table.remove(self.floating,1) end
	table.insert(self.floating,{
		start=self.run.t,text=text,quiet=quiet,
		x=math.clamp(p.X/math.max(1,size.X)+0.08,0.15,0.85),
		y=math.clamp(p.Y/math.max(1,size.Y),0.72,0.8),
	})
end

function Feedback:event(e,s)
	local kind = e.type
	if self.onEffect then self.onEffect(e,s) end
	if self.run.mode~="park" then
		self.indicator:onEvent(e)
		if kind=="zone" and e.index>0 then self.zone,self.split=string.lower(e.name),e.split
		elseif kind=="pump" and e.good then
			self:callout(s,if e.streak>1 then "pump ×"..e.streak else "pump",true)
		elseif kind=="callout" and not shared.PILL_CALLOUTS:has(e.text) then
			self:callout(s,string.lower(e.text)..(if e.value and e.value~=0 then " "..e.value else ""))
		elseif kind=="bail" then self:show(reasons[s.bailReason] or "Hit "..s.bailReason,true)
		end
		return
	end
	-- In the sandbox the distance and result are part of the experiment.
	if kind=="land" then
		local mark = self.last
		if mark and mark.piece=="landing" and s.takeoffZ<mark.z and s.takeoffZ>mark.z-16 then
			self:measure(mark,s)
			return
		end
		local distance = math.sqrt((s.x-s.takeoffX)^2+(s.z-s.takeoffZ)^2)
		if distance<3 then return end
		self.readout = string.format("Last jump  %.1f m",distance)
		local diff = ""
		if mark then
			local delta = distance-(self.run.jumps[mark.index] or distance)
			if math.abs(delta)>0.1 then diff=string.format(" · %+.1f m",delta) end
			self.run.jumps[mark.index]=distance
		end
		self:show((if self.trickTime==s.t then self.trick.." · " else "")..e.grade.." landing"..diff,e.grade=="slam")
	elseif kind=="trick" then
		self.trick,self.trickTime = e.name,s.t
		self:show(e.name)
	elseif kind=="trickBoost" then
		self:show(string.format("%s · +%.1f km/h",self.trick,e.gain*3.6))
	elseif kind=="pump" and e.good then self:show("Pump ×"..e.streak)
	elseif kind=="driftBoost" or kind=="railSnap" or kind=="carveSnap" then
		local name = if kind=="railSnap" then "Rail snap" elseif kind=="carveSnap" then "Carve" else "Slide boost"
		self:show(string.format("%s  +%.1f m/s",name,e.gain))
	elseif kind=="bail" then
		self:show(reasons[s.bailReason] or "Hit "..s.bailReason,true)
	elseif labels[kind] and self.trickTime~=s.t then self:show(labels[kind])
	end
end

function Feedback:tick(s)
	local run = self.run
	if run.route~="yard" then return end
	if self.braked and s.z>self.braked.z+5 then self.braked=nil end
	if s.mode~="ground" then return end
	local spot = coach:closest(run.grid.spots,s)
	if spot then self.last=spot end
	if not spot or spot.piece~="brake" or spot==self.braked or s.z>spot.z+5 then return end
	if s.speed==0 then self.braked=spot;self:measure(spot,s)
	elseif coach:pastBox(spot,s.z) then self.readout="Past the box" end
end

function Feedback:cue(source)
	local run = self.run
	local s = run.s
	local grid = run.route=="yard"
	local spot = if grid then coach:closest(run.grid.spots,s) else nil
	if spot then self.last=spot elseif s.mode=="air" then spot=self.last end
	local line = if grid then nil else runs:laneAt(run.line,s.x)
	local view = coach:approaching(run.course,s)
	local m = view.surface
	local q = coach:coaching(s,spot,line,view.target,run.waiting,m,view.crossing)
	if m and s.z<=m.z then
		if m.kind=="seesaw" then
			self.readout = string.format("Board  %+.0f°",math.deg(math.atan(m.boards[1].deck.slope-m.grade)))
		elseif m.kind=="collapse" then
			local count=0
			for i in m.boards do if surfaces:panelDelay(m,i-1,s.runTime)>0 then count+=1 end end
			self.readout=string.format("Panels up  %d / %d",count,#m.boards)
		elseif m.kind=="belt" then
			self.readout=string.format("Belt %s  %.1f m",if m.setting>0 then "→" else "←",s.x-m.x)
		elseif m.kind=="ice" then
			if s.braking and not self.braking then self.braking=s.distance end
			self.readout=if self.braking then string.format("Braking  %.1f m",s.distance-self.braking)
				elseif math.abs(s.skidX)>0.4 then string.format("Slide  %.1f m/s",math.abs(s.skidX))
				else "Tyre grip  "..m.setting.."%"
		end
	end
	if not s.braking or not m or m.kind~="ice" then self.braking=nil end
	if grid and s.mode=="ground" and s.speed>0.7 and not s.reversing then
		if math.cos(s.heading)<-0.35 then q={"map","Turn toward the arrows or pick a start"}
		elseif not spot and run.solo then q={"retry","Retry or choose a spot on the grid"} end
	end
	local key = coach:cap(q,source=="touch",source=="pad")
	if q[1]=="map" and source=="pad" then key="D-pad ↑" end
	local heading = "Free ride"
	if line then
		heading = string.format("%02d  /  %s",line+1,runs.stations[line+1].name)
	elseif spot then
		heading = yard.pieces[spot.piece]
		local gap = math.round(s.z-spot.z)
		if gap>0 and (run.waiting or s.speed>1) then heading..=" · "..gap.." m" end
		if run.waiting and run.solo then heading..=" · Solo" end
	end
	local goal = if run.waiting then q[2] else ""
	local action = if run.waiting then (if source=="touch" then "Push up to pedal" else "Hold to pedal") else q[2]
	return heading,key,action,goal,q[3]
end

return Feedback
