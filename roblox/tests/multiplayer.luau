-- Studio's local server with two independent clients, no published place.
local test=game:GetService("StudioTestService")
local root=game:GetService("StarterPlayer").StarterPlayerScripts.Citadel
local hook,count=string.gsub(root.Source,"App%.new%(%)%:launch%(%)","local app=App.new();app:launch()")
assert(count==1,"Expected the regular client startup")
print("CitadelBench begin",version())
local result=Instance.new("RemoteEvent",game:GetService("ReplicatedStorage"))
result.Name="BenchResult"
local server=Instance.new("Script")
server.Source=[==[
local test=game:GetService("StudioTestService")
local result=game:GetService("ReplicatedStorage"):WaitForChild("BenchResult")
local host,report
local function finish(data)
	print("CitadelBench server",data)
	test:EndTest(data)
end
result.OnServerEvent:Connect(function(player,kind,data)
	if kind=="loaded" then
		host=host or player
		result:FireClient(player,host)
	elseif kind=="error" then finish("error: "..data)
	elseif kind=="done" then
		if not report then report={player=player,data=data};return end
		assert(player~=report.player and data.start==report.data.start)
		finish(game:GetService("HttpService"):JSONEncode({first=report.data,second=data}))
	end
end)
task.delay(159,function() finish("timeout") end)
]==]
server.Parent=game:GetService("ServerScriptService")
root.Source=hook..[==[

local result=game:GetService("ReplicatedStorage"):WaitForChild("BenchResult")
local function trial()
	local players=game:GetService("Players")
	local me=players.LocalPlayer
	local crew,run=app.crew,app.run
	local host
	local function waitFor(name,fn)
		local deadline=os.clock()+45
		repeat
			task.wait()
			assert(app.state~="error","Failed to load "..name)
			assert(os.clock()<deadline,"Timed out at "..name.." in "..app.state)
		until fn()
		print("CitadelBench client",me.Name,name)
	end
	result.OnClientEvent:Connect(function(p) host=p end)
	waitFor("title",function() return app.state=="title" and crew.lobby end)
	result:FireServer("loaded")
	waitFor("role",function() return host and #players:GetPlayers()==2 end)
	local first=host==me
	local original=run.layout
	if first then
		run:edit(2,{piece="ramp",approach=36,size=2,extra="boost"},true)
		run.speed=17
		app:start("park","yard",2)
		waitFor("my grid",function() return app.state=="ride" and crew.connected end)
		app:command("crew","key")
		assert(app.state=="crew" and table.find(crew.actions,"ready"))
		crew:choose("ready")
	else
		waitFor("invitation",function() return host:GetAttribute("LinedUp") and host:GetAttribute("RideCourse")=="yard" end)
		app:command("crew","key")
		assert(app.state=="crew" and table.find(crew.actions,host))
		crew:choose(host)
	end
	waitFor("joined",function() return app.state=="ride" and crew.start end)
	assert(run.layout[3].extra=="boost" and run.solo and run.speed==17 and run.spot==2)
	local start=crew.start
	assert(run.s.runTime==0,"Bike moved before the signal")
	-- Keep the guest just behind the host. Both clients must see the
	-- other bike leave the edited four-metre ramp, not just spawn.
	local studs=require(script.Units).studs
	local function checkBounds(bike)
		for _,part in bike.parts do
			assert((part.Position/studs-bike.root.Position).Magnitude<2,"Rider mesh off the course")
		end
	end
	local furthest,viewed,peak,names=0,0,0,0
	local shadowOnRamp,shadowOnGround=false,false
	local function checkShadow(slot)
		local cast=slot.shadow.cast
		local remote,own=cast.mask,app.scene.shadow.cast.mask
		assert(remote.image==own.image and remote.offset~=own.offset,"Riders share the same shadow pixels")
		assert(cast.part:IsDescendantOf(workspace),"Other rider lost their shadow")
		if cast.part.Transparency>=1 then return end
		local deck=cast.hasDeck
		if (deck and shadowOnRamp) or (not deck and shadowOnGround) then return end
		local pixels=remote.image:ReadPixelsBuffer(remote.offset,remote.size)
		local count=0
		for i=3,buffer.len(pixels)-1,4 do
			if buffer.readu8(pixels,i)>80 then count+=1 end
		end
		assert(count>70 and count<buffer.len(pixels)/8,"Remote rider's silhouette is missing or solid")
		if deck then shadowOnRamp=true else shadowOnGround=true end
	end
	local untilTime=start+8
	repeat
		local now=workspace:GetServerTimeNow()
		if first or now-start>1.2 then app.controls.held.up=1 end
		if now<start and run.s.runTime>0 then error("False start") end
		checkBounds(app.scene.rider)
		for _,slot in crew.rivals.pool do
			if slot.bike.model.Parent and slot.current then
				checkBounds(slot.bike)
				checkShadow(slot)
				assert((slot.anchor.WorldPosition/studs-slot.bike.root.Position).Magnitude<0.03,"Rider label detached")
				assert(slot.label.Text==slot.current.player.DisplayName,"Rider name mismatch")
				if slot.tag.Enabled then names+=1 end
				peak=math.max(peak,slot.bike.root.Position.Y)
				viewed+=1
				furthest=math.max(furthest,slot.current.distance)
			end
		end
		task.wait()
	until workspace:GetServerTimeNow()>=untilTime
	assert(app.state=="ride" and furthest>2 and viewed>3,"Did not see another rider move")
	assert(peak>5,"The other rider never rose above the ramp")
	assert(shadowOnGround and shadowOnRamp,"Missing remote projection on the grid or the ramp")
	if not first then
		assert(names>0,"Could not see the lead rider’s name")
		app:command("crew","key")
		assert(table.find(crew.actions,"mine"))
		crew:choose("mine")
		waitFor("restored",function() return app.state=="ride" and crew.connected end)
		assert(run.layout==original and not run.solo and not run.layout[3].extra)
	end
	return {host=first,start=start,visibleFrames=viewed,metres=furthest,peak=peak,names=names,course=run.route}
end
local ok,data=xpcall(trial,debug.traceback)
result:FireServer(if ok then "done" else "error",data)
]==]
task.wait(7)
local report=test:ExecuteMultiplayerTestAsync(2,{})
print("CitadelBench report",report)
assert(type(report)=="string" and string.sub(report,1,1)=="{",tostring(report))
