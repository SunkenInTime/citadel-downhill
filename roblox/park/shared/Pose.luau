-- A lossy stream of visual poses. RiderState owns the schema, including
-- trick and bone animation channels. Scores and contacts stay local.
local E = game:GetService("ReplicatedStorage"):WaitForChild("Engine")
local state = require(E.sim.RiderState)
local fields,limits = {},{}
for name in state:emptySnapshot() do table.insert(fields,name) end
table.sort(fields)
-- Rendering channels outside the simulation snapshot, shared with
-- session ghosts. Both are bounded by Run before being sent.
local extras={"bobTarget","bailTime"}
for _,name in extras do table.insert(fields,name) end
local bounds={
	bobTarget=0.071,bailTime=0.81,
	x=1e6,y=1e6,z=1e6,vx=500,vy=500,vz=500,speed=500,
	pedalPhase=1e8,wheelSpin=1e8,heading=1e8,
}
for i,k in fields do limits[i]=bounds[k] or 128 end
local size = #fields*4
local TURNS={"heading","pedalPhase","wheelSpin"}
local Pose={interval=1/20,range=400}

function Pose.pack(s)
	local out=buffer.create(size)
	for i,k in fields do buffer.writef32(out,(i-1)*4,s[k]) end
	return out
end

function Pose.valid(packet)
	if typeof(packet)~="buffer" or buffer.len(packet)~=size then return false end
	for i,limit in limits do
		local value=buffer.readf32(packet,(i-1)*4)
		if not (math.abs(value)<=limit) then return false end
	end
	return true
end

local X,Y,Z=4*(table.find(fields,"x")-1),4*(table.find(fields,"y")-1),4*(table.find(fields,"z")-1)
function Pose.location(packet)
	return Vector3.new(buffer.readf32(packet,X),buffer.readf32(packet,Y),buffer.readf32(packet,Z))
end

function Pose.unpack(packet)
	local s={}
	for i,name in fields do s[name]=buffer.readf32(packet,(i-1)*4) end
	-- Blending walks an angle round a turn at a time. Somebody else's machine must not be able to make that a long walk.
	for _,name in TURNS do s[name]%=2*math.pi end
	return s
end

function Pose.blend(a,b,alpha,target)
	return state:lerpSnapshot(a,b,math.clamp(alpha,0,1),target)
end

return Pose
