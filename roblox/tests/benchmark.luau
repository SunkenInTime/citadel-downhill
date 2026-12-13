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
task.delay(150,function() test:EndTest("timeout") end)
]==]
server.Parent=game:GetService("ServerScriptService")
root.Source=hook..[==[

local function trial()
	local rs=game:GetService("RunService")
	local stats=game:GetService("Stats")
	local function ready(state)
		repeat task.wait() until app.state==state or app.state=="error"
		assert(app.state==state,app.state)
		return app.hud.gui:GetAttribute("LoadSeconds")
	end
	local load=ready("title")
	app:start("timeAttack")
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
	for _,pair in {{"sky","update"},{"meadow","update"},{"ground","horizon"},{"ground","update"},{"structures","update"},
		{"flocks","update"},{"rider","update"},{"shadow","update"},{"spray","update"}} do
		tap(scene[pair[1]],pair[2],pair[1]..pair[2])
	end
	tap(scene.rider.cape,"update","cape")
	tap(app.run,"advance","simulation")
	tap(app,"frame","client")
	local elapsed,slow,backlog,empty=0,0,0,0
	local wallStart=os.clock()
	app.controls.held.up=true
	while app.run.s.runTime<16 and elapsed<30 do
		local dt=rs.PreRender:Wait()
		app.controls.held.up=true
		table.insert(frames,dt)
		if dt>0.05 then slow+=1 end
		backlog=math.max(backlog,#scene.ground.queue)
		if next(scene.ground.distant)==nil then empty+=1 end
		elapsed+=dt
		sums.renderCPU=(sums.renderCPU or 0)+stats.RenderCPUFrameTime
		sums.renderGPU=(sums.renderGPU or 0)+stats.RenderGPUFrameTime
		assert(app.state=="ride",app.state)
	end
	assert(app.run.s.z < -300,"Rider did not reach the first gate")
	local n=#frames
	table.sort(frames)
	for k,v in sums do sums[k]=math.round(100000*v/n)/100 end
	return game:GetService("HttpService"):JSONEncode({
		load=load,start=start,z=app.run.s.z,frames=n,slow=slow,fps=n/elapsed,wall=os.clock()-wallStart,
		p50ms=frames[math.ceil(n*0.5)]*1000,p95ms=frames[math.ceil(n*0.95)]*1000,meanMS=sums,
		p99ms=frames[math.ceil(n*0.99)]*1000,maxMS=frames[n]*1000,
		peakQueue=backlog,endQueue=#scene.ground.queue,noValleyFrames=empty,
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
