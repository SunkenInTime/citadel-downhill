-- Roblox owns identity, room membership and the start clock. The bike and
-- every collision are simulated locally. Another rider cannot move your bike.
local Players=game:GetService("Players")
Players.CharacterAutoLoads=false
local race=game:GetService("ReplicatedStorage"):WaitForChild("Race")
local Ride=require(race.Ride)
local Pose=require(race.Pose)
local lobby=Instance.new("RemoteEvent")
local stream=Instance.new("UnreliableRemoteEvent")
local riders={}
local groupSerial=0
local function playerAdded(player)
	if riders[player] then return end
	riders[player]={messages=8,packets=4,last=os.clock()}
end

-- Two independent small bursts. Losing a pose has no effect on invitations.
local function accept(r,kind)
	if not r then return false end
	local now=os.clock()
	local elapsed=now-r.last
	r.last=now
	r.messages=math.min(8,r.messages+elapsed*4)
	r.packets=math.min(4,r.packets+elapsed*22)
	if r[kind]<1 then return false end
	r[kind]-=1
	return true
end

local function ready(player,r,value)
	r.ready=value
	player:SetAttribute("LinedUp",value)
end

local function change(player,r,data,serial)
	if type(serial)~="number" or not (serial>=1 and serial<=2^31) or serial%1~=0 then return end
	local route=Ride.unpack(data)
	if not route and data~="" then return end
	ready(player,r,false)
	r.position,r.sequence=nil,0
	r.data,r.route,r.serial=data,route,serial
	local group
	if route then
		for peer,other in riders do
			if peer~=player and other.route and other.route.group==route.group then
				group=other.group
				break
			end
		end
		if not group then
			groupSerial+=1
			group=groupSerial
		end
	end
	r.group=group
	player:SetAttribute("RideCourse",if route then route.course else nil)
	player:SetAttribute("RideStart",if route then route.index else nil)
	lobby:FireClient(player,"entered",serial,group)
end

local function queue(player,r)
	if not r.route then return end
	ready(player,r,true)
	local waiting={}
	for peer,other in riders do
		if other.ready and other.data==r.data then table.insert(waiting,peer) end
	end
	if #waiting<2 then return end
	local start=workspace:GetServerTimeNow()+3.35
	for _,peer in waiting do
		local other=riders[peer]
		ready(peer,other,false)
		lobby:FireClient(peer,"go",other.serial,start)
	end
end

Players.PlayerAdded:Connect(playerAdded)
for _,player in Players:GetPlayers() do playerAdded(player) end
Players.PlayerRemoving:Connect(function(player)
	riders[player]=nil
end)

lobby.OnServerEvent:Connect(function(player,action,value,serial)
	local r=riders[player]
	if not accept(r,"messages") then return end
	if action=="enter" then change(player,r,value,serial)
	elseif action=="join" then
		local host=riders[value]
		if value~=player and host and host.route then
			lobby:FireClient(player,"visit",host.data,host.ready)
		else lobby:FireClient(player,"away") end
	elseif action=="queue" and r.serial==value then queue(player,r)
	elseif action=="cancel" then ready(player,r,false) end
end)

stream.OnServerEvent:Connect(function(player,serial,sequence,packet)
	local r=riders[player]
	if not accept(r,"packets") or not r.group or serial~=r.serial then return end
	if type(sequence)~="number" or not (sequence>r.sequence and sequence<2^31)
		or sequence%1~=0 or not Pose.valid(packet) then return end
	local now=workspace:GetServerTimeNow()
	local p=Pose.location(packet)
	r.position,r.sequence,r.received=p,sequence,now
	for peer,other in riders do
		if player==peer or other.group~=r.group or not other.position or now-other.received>1 then continue end
		if (other.position-p).Magnitude<Pose.range+12 then
			stream:FireClient(peer,other.serial,player,now,packet)
		end
	end
end)
lobby.Name,stream.Name="Lobby","Stream"
lobby.Parent,stream.Parent=race,race
