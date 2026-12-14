-- Run using the Studio CLI's RunScript task on a local copy of the place.
-- The two test-only scripts below are never saved into the exported game.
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
result.OnServerEvent:Connect(function(_,data) test:EndTest(data) end)
task.delay(305,function() test:EndTest("timeout") end)
]==]
server.Parent=game:GetService("ServerScriptService")
root.Source=hook..[==[

-- Read back the actual vertex positions after the ring has wrapped.
-- A nonempty queue and plenty of generated rows can still leave sky
-- visible between two tiles frozen at different provisional heights.
local function checkFront(ground)
	local assets=game:GetService("AssetService")
	local scale=require(script.Units).studs
	local ridge=assert(ground.distant.ridge,"Missing Endless horizon")
	local row=math.ceil(ridge.front/192)
	local function edge(part,z)
		local mesh=assets:CreateEditableMeshAsync(part.MeshContent,{FixedSize=true})
		local heights={}
		for _,id in mesh:GetVertices() do
			local pos=part.CFrame * (mesh:GetPosition(id)*scale) / scale
			if math.abs(pos.Z-z)<0.01 then heights[math.round(pos.X)]=pos.Y end
		end
		mesh:Destroy()
		return heights
	end
	local maxGap,count=0,0
	local far=edge(ridge.part,row*192)
	for i=row,row+2 do
		local tile=assert(ground.distant["valley -1:"..i],"Gap in front of the rider")
		local surface=tile.part.Valley
		local near=edge(surface,i*192)
		for x=-192,0,8 do
			assert(far[x] and near[x],"Missing vertex on a shared valley edge")
			maxGap=math.max(maxGap,math.abs(far[x]-near[x]))
			count+=1
		end
		if i<row+2 then far=edge(surface,(i+1)*192) end
	end
	assert(maxGap<0.002,"Split in the valley of "..maxGap.." metres")
	return count,maxGap
end

local function trial()
	local rs=game:GetService("RunService")
	local stats=game:GetService("Stats")
	local function ready(state)
		repeat task.wait() until app.state==state or app.state=="error"
		assert(app.state==state,app.state)
		return app.hud.gui:GetAttribute("LoadSeconds")
	end
	local load=ready("title")
	local trialName=script:GetAttribute("Trial") or "benchmark"
	local endless=trialName=="endurance"
	local longRide=trialName~="benchmark"
	app:start(if endless then "endless" else "timeAttack")
	local start=ready("ride")
	local sums,frames={},{}
	local function tap(obj,key,label)
		if not obj then return end
		local f=obj[key]
		if not f then return end
		obj[key]=function(self,...)
			local at=os.clock()
			local value=f(self,...)
			sums[label]=(sums[label] or 0)+os.clock()-at
			return value
		end
	end
	local scene=app.scene
	for _,pair in {{"sky","update"},{"meadow","update"},{"ground","update"},{"structures","update"},
		{"flocks","update"},{"rider","update"},{"shadow","update"},{"spray","update"}} do
		tap(scene[pair[1]],pair[2],pair[1]..pair[2])
	end
	if scene.clouds then tap(scene.clouds,"update","clouds") end
	tap(scene.rider.cape,"update","cape")
	tap(app.run,"advance","simulation")
	tap(app,"frame","client")
	local elapsed,slow,backlog,empty=0,0,0,0
	print("CitadelBench ride begin",trialName)
	local wallStart=os.clock()
	local minLead,mark,lastZ,stall=math.huge,0,0,0
	local run=app.run
	local crossing
	local stoneSpans,lastSpan=0,nil
	local function riding()
		if not longRide then return run.s.runTime<16 and elapsed<30 end
		if endless and run.s.z<=-2175 then return false end
		return app.state=="ride" and elapsed<236
	end
	app.controls.held.up=true
	while riding() do
		local dt=rs.PreRender:Wait()
		app.controls.held.up=true
		if longRide then
			local s=run.s
			-- Steer through the regular analog control path. Take the open
			-- line left of the towers, then line up with the Citadel arch.
			local aim=if s.z < -2540 then -12 else -95+5*math.sin(s.z/169)
			local desired=math.clamp((aim-s.x)*0.3,-11,11)
			app.controls.stick=Vector2.new(math.clamp((desired-s.vx)*0.12,-0.9,0.9),0)
			if endless then
				minLead=math.min(minLead,run.generator.rowGen-run.course.hf:zToRow(s.z))
			elseif s.finished and not crossing then
				crossing={time=s.runTime,score=run.result.score,z=s.z,trace=#run.trace,clock=run.clock,medal=run.result.medal}
				print("CitadelBench crossed",crossing.time,crossing.medal)
			end
			if not endless and s.z < -2820 and s.z > -3000 then
				local key=math.floor(s.x/64)..":"..math.floor(s.z/64)
				local tile=assert(scene.ground.tiles[key],"Missing crossing at "..key)
				if tile.part~=lastSpan then
					local stone=if tile.part.Name=="Causeway" then tile.part else tile.part:FindFirstChild("Causeway")
					assert(stone and stone:FindFirstChild("Causeway stone"),"Missing limestone under the bike at "..key)
					stoneSpans+=1
					lastSpan=tile.part
				end
			end
			if s.z<mark then
				print("CitadelBench range",math.round(s.x),math.round(s.z),math.round(s.speed),run.course.hf.rowLo)
				mark-=500
			end
			if s.z<lastZ-0.05 then lastZ=s.z;stall=0 else stall+=dt end
			assert(stall<9,"Rider stalled at "..math.round(s.z).." m in "..s.mode)
		end
		table.insert(frames,dt)
		if dt>0.05 then slow+=1 end
		backlog=math.max(backlog,#scene.ground.queue)
		if next(scene.ground.distant)==nil then empty+=1 end
		elapsed+=dt
		sums.renderCPU=(sums.renderCPU or 0)+stats.RenderCPUFrameTime
		sums.renderGPU=(sums.renderGPU or 0)+stats.RenderGPUFrameTime
		assert(app.state=="ride" or (longRide and app.state=="results"),app.state)
	end
	local wall,z,distance= os.clock()-wallStart,run.s.z,run.s.distance
	print("CitadelBench ride end",trialName)
	local time,state,oldest=run.s.runTime,app.state,run.course.hf.rowLo
	local endQueue=#scene.ground.queue
	local joins,gap
	assert(empty==0,"Valley disappeared during the run")
	if endless then
		assert(z<=-2175 and minLead>0 and oldest>0,"Endless failed to stream beyond the original rows")
		app.state="boot"
		while scene.ground.busy do task.wait() end
		joins,gap=checkFront(scene.ground)
		app.state=state
		local original=run.course.hf
		app:command("restart","key")
		ready("ride")
		assert(run.s.z>-50 and run.course.hf.rowLo==0 and original~=run.course.hf,"Restart reused discarded rows")
	elseif longRide then
		assert(state=="results" and run.s.finished and z<=-3205,"Rider did not finish the descent")
		assert(stoneSpans>=3,"Did not sample the full causeway")
		assert(run.banked and run.pb and #run.pb>0,"Finished without a session best and ghost")
		assert(crossing and crossing.time==time and crossing.score==run.result.score and crossing.trace==#run.pb,
			"Coasting changed the time, score or recorded ghost")
		assert(math.abs(run.clock-crossing.clock-2.6)<0.11 and z<crossing.z-5,"Missing gatehouse camera follow")
		local medal
		for _,label in app.hud.root:GetDescendants() do
			if label:IsA("TextLabel") and label.Text:match(" medal$") then medal=label.Text end
		end
		assert(crossing.medal=="Citadel" and medal=="citadel medal","Missing Citadel medal for the reference ride")
	else
		assert(z < -300,"Rider did not reach the first gate")
	end
	local n=#frames
	table.sort(frames)
	for k,v in sums do sums[k]=math.round(100000*v/n)/100 end
	return game:GetService("HttpService"):JSONEncode({
		trial=trialName,load=load,start=start,z=z,state=state,distance=distance,time=time,wall=wall,
		crossing=crossing,frames=n,slow=slow,fps=n/elapsed,oldest=oldest,minLead=if endless then minLead else nil,
		p50ms=frames[math.ceil(n*0.5)]*1000,p95ms=frames[math.ceil(n*0.95)]*1000,meanMS=sums,
		p99ms=frames[math.ceil(n*0.99)]*1000,maxMS=frames[n]*1000,
		peakQueue=backlog,endQueue=endQueue,noValleyFrames=empty,stoneSpans=stoneSpans,joinedVertices=joins,maxGap=gap,
	})
end
print("CitadelBench client")
local ok,data=xpcall(trial,debug.traceback)
game:GetService("ReplicatedStorage"):WaitForChild("BenchResult"):FireServer(if ok then data else "error: "..data)
]==]
-- Give Studio's place session a chance to finish initializing. Invoking the
-- test while the place is still opening can cause an early nil result.
task.wait(7)
local report=test:ExecutePlayModeAsync({})
print("CitadelBench report",report)
assert(type(report)=="string" and string.sub(report,1,1)=="{",tostring(report))
