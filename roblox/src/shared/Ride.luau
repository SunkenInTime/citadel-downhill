-- A ride invitation copies a fixed number of choices from the same palette
-- the editor uses. No names, asset ids, scripts or custom geometry go over it.
local E = game:GetService("ReplicatedStorage"):WaitForChild("Engine")
local yard = require(E.world.course.yard)
local lines = require(E.world.course.park)
local Ride = {}
local routes = {"timeAttack","flowScore","endless","park","yard"}
Ride.speeds = {0,10,17,24}
Ride.runups = {16,24,36}
Ride.names = {timeAttack="Time attack",flowScore="Flow score",endless="Endless",park="Downhill",yard="Sandbox"}

function Ride.pack(run)
	local course = if run.mode=="park" then run.route else run.mode
	local code = table.find(routes,course)
	if not code then return "" end
	if course=="park" then return string.char(code,run.line) end
	if course=="endless" then return string.char(code)..tostring(run.seed) end
	if course~="yard" then return string.char(code) end
	local chunks={string.char(code,run.spot,table.find(Ride.speeds,run.speed),if run.solo then 1 else 0)}
	for _,p in run.layout do
		local extra=if p.extra then table.find(yard.approachItems,p.extra) else 0
		table.insert(chunks,string.char(table.find(yard.palette,p.piece),p.size*3+table.find(Ride.runups,p.approach),extra))
	end
	return table.concat(chunks)
end

function Ride.unpack(data)
	if type(data)~="string" then return end
	local course=routes[string.byte(data,1)]
	if not course then return end
	local out={course=course,group=course,index=0}
	if course=="yard" then
		if #data~=4+#yard.defaults*3 then return end
		local spot,speed,solo=string.byte(data,2,4)
		if spot>=#yard.defaults or not Ride.speeds[speed] or solo>1 then return end
		out.index,out.speed,out.solo,out.layout=spot,Ride.speeds[speed],solo==1,{}
		for i=1,#yard.defaults do
			local id,opts,extra=string.byte(data,i*3+2,i*3+4)
			local piece=yard.palette[id]
			if not piece or not yard:canPlace(piece,i-1) or opts<1 or opts>9
				or extra>#yard.approachItems then return end
			out.layout[i]={piece=piece,approach=Ride.runups[(opts-1)%3+1],
				size=math.floor((opts-1)/3),extra=yard.approachItems[extra]}
		end
		-- Neighbours who started at different plots can still meet.
		out.group=course..string.char(if out.solo then spot else 255)..string.sub(data,5)
	elseif course=="park" then
		if #data~=2 or string.byte(data,2)>=#lines.stations then return end
		out.index=string.byte(data,2)
	elseif course=="endless" then
		local date=data:match("^.%d%d%d%d%d%d%d%d$")
		if not date then return end
		local seed=tonumber(data:sub(2))
		if seed<20000101 or seed>29991231 then return end
		out.seed,out.group=seed,data
	elseif #data~=1 then return
	else out.group="descent" end
	return out
end

function Ride.label(course,index)
	if course=="park" or course=="yard" then
		return Ride.names[course].."  ·  "..string.format("%02d",index+1)
	end
	return Ride.names[course] or "At the title screen"
end

return Ride
