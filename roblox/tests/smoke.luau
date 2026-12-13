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
task.delay(250,function() test:EndTest("timeout") end)
]==]
server.Parent=game:GetService("ServerScriptService")
root.Source=hook..[==[

-- Run the production skinned rider against a flat road with periodic
-- 67 ms stalls. A solver using all the bike travel but only part of the
-- frame time folds the hem against the collar on this sequence.
local function ridingPose()
	local engine=game:GetService("ReplicatedStorage").Engine
	local b=app.scene.rider
	local cape=b.cape
	local s=require(engine.sim.RiderState):emptySnapshot()
	local mesh=require(script.Mesh)
	local studs=require(script.Units).studs
	local function bind(name) return Vector3.new(unpack(mesh.nodes[name].offset)) end
	local hand=bind("ForearmL")+Vector3.new(.00439379,-.08236206,-.2655265)
	local grip=bind("ForkGroup")+Vector3.new(-.277,.153,-.078)
	local ankle,spindle=bind("BootL"),bind("PedalLeft")
	local t,span,count,fingers,feet=0,0,0,0,0
	s.speed,s.vz,s.pedal=30,-30,1
	cape.surface,cape.drive.updraft,cape.drive.still=0,0,0
	for i=1,144 do
		local dt=if i%4==0 then 1/15 elseif i%3==0 then 1/165 else 1/60
		t+=dt
		s.z,s.pedalPhase,s.wheelSpin=-30*t,t*12,t*90
		cape.clock=t
		b:update(s,dt,i==1)
		local rig,c=b.rig,cape.cloth
		-- A remote bike joining the scene must not evict the local
		-- rider for a frame. Check the actual mesh bounds and bones
		-- together, including when a frame spans a couple of metres.
		for _,part in b.parts do
			assert((part.Position/studs-b.root.Position).Magnitude<2,"Bike outside its mesh bounds")
			for _,name in {"Head","ForearmL","BootL","FrontWheel","RearWheel"} do
				local expected=b.root*rig[name]*bind(name)
				local actual=part[name].TransformedWorldCFrame.Position/studs
				assert((actual-expected).Magnitude<0.001,"Rider mesh separated at "..name)
			end
		end
		fingers=math.max(fingers,(rig.ForearmL*hand-rig.ForkGroup*grip).Magnitude)
		feet=math.max(feet,(rig.BootL*ankle-(rig.CrankGroup*spindle+Vector3.new(0,.081,.08))).Magnitude)
		if t>1 then
			span+=(c.pos[c.n-math.floor(c.cols/2)]-c.anchorPrev[2]).Magnitude
			count+=1
		end
		if i%12==0 then task.wait() end
	end
	local fx=app.scene.spray.system
	fx:clear()
	s.grind=1
	b:stone(fx,s,.1)
	assert(#fx.plumes>0 and #fx.wisps==0,"Straight rolling should only lift dust")
	s.railScrape,s.railYaw=1,.5
	b:stone(fx,s,.08)
	assert(#fx.wisps>0,"No sparks from the rear tyre")
	local before=#fx.wisps
	s.railSnap=1
	b:stone(fx,s,1/60)
	assert(#fx.wisps>=before+30,"No spark burst on the snap")
	fx:clear()
	s.grind,s.wallOn,s.wallRoll,s.wallGrip=0,1,1,0
	b:stone(fx,s,1/60)
	assert(#fx.plumes==0 and #fx.wisps==0,"Airborne tyres sprayed stone")
	s.wallGrip=1
	b:stone(fx,s,1/60)
	assert(#fx.plumes>=14,"No dust burst on re-grip")
	return {hand=fingers,boot=feet,span=span/count}
end

-- Read back the actual moving mesh. The UV grid and the height window
-- have to stay over the bike as it crosses the three-metre rebase.
local function groundCover()
	local meadow=app.scene.meadow
	local root=meadow.roots
	local field=require(script.Field)
	local unit=require(script.Units).studs
	local hf=app.run.course.hf
	local x,z=root.x,root.z
	assert(root.visible and math.abs(x-app.run.draw.x)<=0.51 and math.abs(z-app.run.draw.z)<=0.51,
		"Ground detail did not follow the bike")
	local center=root.part.Position/unit
	local count=0
	for i,v in root.verts do
		local pos=root.m:GetPosition(v)+center
		if math.abs(pos.X-x)<=9 and math.abs(pos.Z-z)<=9 then
			local h=field.height(hf,hf.h.data,pos.X,pos.Z)
			assert(math.abs(pos.Y-h-0.018)<0.001,"Undergrowth separated from the slope")
			count+=1
		end
	end
	assert(count==19*19,"The ground detail left part of the wheel path uncovered")
	local cells={}
	local function checkCell(patch)
		local at=patch.part.Position
		assert(not cells[at] and at==patch.origin and at.Y>workspace.FallenPartsDestroyHeight
			and patch.part:IsDescendantOf(workspace),"A grass patch lost its fixed origin")
		cells[at]=true
	end
	local tested=0
	for _,patches in meadow.active do
		for _,patch in patches do
			if not patch then continue end
			checkCell(patch)
			local sign=if patch.flipped then -1 else 1
			for j,bone in patch.bones do
				-- The ends of a moving blade sweep either side of its root.
				local at=bone.TransformedWorldCFrame.Position
				if patch.sweep then at=(at+patch.sweep[j].TransformedWorldCFrame.Position)*0.5 end
				assert(math.abs(at.X/unit-patch.x-sign*patch.bx[j])<0.002
					and math.abs(at.Z/unit-patch.z-sign*patch.bz[j])<0.002,
					"Grass roots shifted as the patch crossed a tile")
				tested+=1
			end
		end
	end
	assert(tested>0,"No visible grass patches")
	for _,pool in meadow.pools do
		for _,patch in pool do
			checkCell(patch)
			assert(patch.bones[1].Transform==CFrame.identity,"Retired grass was left on the course")
		end
	end
	return count
end

local function trial()
	local storage=game:GetService("ReplicatedStorage")
	local Ride,Pose=require(storage.Race.Ride),require(storage.Race.Pose)
	local Field=require(script.Field)
	local r,controls,scene=app.run,app.controls,app.scene
	local report={modes={},plots=0,lines=0,fields={}}
	local function waitFor(name,fn)
		local deadline=os.clock()+48
		repeat
			task.wait()
			assert(app.state~="error","Client stopped while testing "..name)
			assert(os.clock()<deadline,"Timed out at "..name.." in "..app.state)
		until fn()
	end
	local function ready(state)
		waitFor(state,function() return app.state==state and app.hud.gui:GetAttribute("State")==state end)
	end
	local function checkMode()
		ready("ride")
		local group=Ride.pack(r)
		local course=Ride.unpack(group)
		assert(course and not Ride.unpack(group.."!") and not Ride.unpack(group:sub(1,-2)))
		assert(not Ride.unpack(nil) and not Ride.unpack(""))
		local packet=Pose.pack(r.draw)
		assert(Pose.valid(packet) and not Pose.valid("pose") and not Pose.valid(buffer.create(2)))
		local from,to=Pose.unpack(packet),Pose.unpack(packet)
		from.bobTarget,from.bailTime=-.04,0
		to.bobTarget,to.bailTime=.06,.8
		local air=Pose.pack(to)
		assert(Pose.valid(air),"Rejected valid rider motion")
		local blended=Pose.blend(from,Pose.unpack(air),.5,table.clone(from))
		assert(math.abs(blended.bobTarget-.01)<.00001 and math.abs(blended.bailTime-.4)<.00001)
		to.bailTime=0/0
		assert(not Pose.valid(Pose.pack(to)),"Accepted invalid rider motion")
		buffer.writef32(packet,0,0/0)
		assert(not Pose.valid(packet),"Non-finite pose")
		buffer.writef32(packet,0,math.huge)
		assert(not Pose.valid(packet),"Infinite pose")
		table.insert(report.modes,course.course)
		local hf=r.course.hf
		-- Include every height and shadow, even outside the test ride.
		local field=if r.route=="park" then "Park" elseif r.route=="descent" then "Descent" else nil
		if field and not report.fields[field.."h"] then
			local enc=game:GetService("EncodingService")
			for _,key in {"h","map","ceil"} do
				local hash=enc:ComputeBufferHash(hf[key].data,Enum.HashAlgorithm.Sha256)
				report.fields[field..key]=buffer.tostring(enc:Base64Encode(hash))
			end
		end
		for k=1,140 do
			local x=hf.x0-25+(k*13.743)%(hf.nx*hf.cell+50)
			local z=r.s.z+11-(k*35.7)%472
			assert(math.abs(hf:heightAt(x,z)-Field.height(hf,hf.h.data,x,z))<0.00001)
			assert(math.abs(hf:mapAt(x,z,k%4)-Field.map(hf,hf.map.data,x,z,k%4))<0.00001)
		end
		print("CitadelBench loaded",course.course,app.hud.gui:GetAttribute("LoadSeconds"))
	end
	local function resultText()
		local lines={}
		for _,label in app.hud.root:GetDescendants() do
			if label:IsA("TextLabel") then table.insert(lines,label.Text) end
		end
		return table.concat(lines,"\n")
	end
	local function move(seconds)
		local began=r.s.z
		waitFor("riding",function()
			controls.held.up=1
			return r.s.runTime>=seconds
		end)
		controls:reset()
		assert(app.state=="ride" and r.s.z<began-1 and Pose.valid(Pose.pack(r.draw)))
	end

	-- The footprint must follow the sliding rear wheel, then leave the
	-- gap under a jump untouched even when one frame spans several metres.
	local function testTrail()
		move(4.1)
		local tyre=scene.meadow.tyre
		local engine=require(storage.Engine.config.tuning)
		controls.held.left,controls.held.down=1,1
		local started=r.s.runTime
		waitFor("braking turn",function() return r.s.runTime-started>0.68 end)
		local draw=r.draw
		local pivot=engine.DRIFT.pivotFwd
		local x=draw.x-pivot*math.sin(draw.heading)+(pivot+engine.PHYS.wheelOffset)*math.sin(draw.heading-draw.driftAngle)
		assert(r.s.drifting and math.abs(draw.driftAngle)>0.2 and math.abs(tyre.x-x)<0.001,"Trail missed sliding wheel")
		local charge=app.feedback.indicator.view
		assert(charge and charge.chips[1]=="DRIFT" and charge.bar>0,"Slide charge hidden during a braking turn")
		assert(tyre.touching and #tyre.marks>=5,"Sliding tyre left no marks")
		for i=2,#tyre.marks do
			local gap=(tyre.marks[i].center-tyre.marks[i-1].center).Magnitude
			assert(gap<0.41,"Broken line on a fast turn")
		end
		controls:reset()
		controls:down("W","up","key")
		controls:down("Space","light","key")
		started=r.s.runTime
		waitFor("preload",function() return r.s.runTime-started>0.25 end)
		local payout=app.feedback.indicator.view
		assert(payout and payout.tone=="boost" and payout.score:match("^%+%d+%.%d m/s$"),"No speed readout on release")
		controls:up("Space")
		waitFor("leaving grass",function() return r.s.mode=="air" end)
		local last=tyre.marks[1].time
		local takeoff=tyre.marks[1].center
		waitFor("landing in grass",function()
			if r.s.mode=="air" then assert(not tyre.touching and tyre.marks[1].time==last,"Stamped a trail in midair") end
			return tyre.touching
		end)
		controls:reset()
		local jump=(tyre.marks[1].center-takeoff).Magnitude
		assert(jump>5 and tyre.marks[2].time==last,"Tyre drew across a jump")
		report.trailGap=jump
	end
	-- Pedal from rest just like a first ride. Cross the fixed measurement
	-- line used by the web test instead of estimating time to touchdown.
	local function measureJump()
		local start=r.s.z
		local airborne=false
		controls:down("W","up","key")
		waitFor("landing",function()
			airborne=airborne or r.s.mode=="air"
			assert(r.s.runTime<10,"Ramp not reached at "..r.s.z.." in "..r.s.mode)
			return start-r.s.z>=61
		end)
		controls:up("W")
		local distance=r.jumps[r.spot]
		assert(airborne and r.s.mode=="ground" and distance and distance>10,
			"No completed jump at "..r.s.z.." in "..r.s.mode.." ("..app.feedback.readout..")")
		assert(app.feedback.readout==string.format("Last jump  %.1f m",distance))
		print("CitadelBench landing",distance,r.s.runTime)
		return distance
	end

	ready("title")
	local grass=assert(scene.grass,"Missing title meadow")
	local gui=app.hud.gui
	local origin=game:GetService("GuiService"):GetGuiInset()
	assert((gui.AbsoluteSize-workspace.CurrentCamera.ViewportSize).Magnitude<2
		and (gui.AbsolutePosition+origin).Magnitude<2,
		"Touch controls and projected labels use different screen origins")
	app:command("up","key")
	app:command("confirm","key")
	checkMode()
	assert(r.spot==2 and r.waiting and r.route=="yard" and not scene.lens.Enabled)
	-- Track and lighting data must retire with the hill. Keep just
	-- the skins, with both ends of every moving blade off the grid.
	assert(not scene.meadow and scene.grass==grass)
	for _,patches in grass do
		for _,patch in patches do
			for i,bone in patch.bones do
				assert(bone.Transform==CFrame.identity,"Grass over the sandbox")
				assert(not patch.sweep or patch.sweep[i].Transform==CFrame.identity,"Blade streak over the sandbox")
			end
		end
	end
	local before=app.audio.engine.muted
	app:command("mute","key")
	assert(app.audio.engine.muted~=before)
	app:command("mute","key")
	app:command("camera","key")
	assert(r.side)
	app:command("camera","key")
	app:command("slow","key")
	assert(r.slow)
	app:command("slow","key")
	report.jump=measureJump()
	app:command("restart","key")
	ready("ride")
	assert(r.waiting and r.ghost and scene.ghost and r.s.runTime==0)
	app:command("grid","key")
	assert(app.state=="map" and app.panel.page=="yard")
	app:command("edit","key")
	assert(app.panel.page=="edit")
	local draft=app.panel.draft
	app.panel.row=table.find(app.panel.fields,"size")
	app:command("right","key")
	assert(draft.size==2)
	app:command("confirm","key")
	ready("ride")
	assert(r.layout[3].size==2 and not r.ghost and not r.jumps[r.spot])
	report.bigJump=measureJump()
	assert(report.bigJump and report.bigJump>report.jump,"A taller launch should change the landing")

	-- Exercise all the unedited approaches with the actual local controls
	-- and cue provider. Keep this independent of the rider's edited course.
	app:command("grid","key")
	local player=require(script.Run).new()
	local hints=require(script.Feedback).new(player)
	controls:reset()
	controls.held.up=1
	for _,route in {"yard","park"} do
		for i=0,29 do
			player:load("park",route,i)
			player.speed=17
			for _,kind in {"key","touch","pad"} do
				local _,_,action,goal=hints:cue(kind)
				assert(#action>0 and #goal>0,"Missing goal for "..route..i)
			end
			for _=1,150 do
				player:advance(1/60,controls)
				hints:cue("key")
			end
			if route=="yard" then report.plots+=1 else report.lines+=1 end
			if i%2==1 then task.wait() end
		end
	end
	controls:reset()
	app:command("grid","key")
	assert(app.panel.page=="park")
	app:command("confirm","key")
	checkMode()
	assert(r.route=="park" and r.waiting)
	move(2)
	app:command("next","key")
	ready("ride")
	assert(r.line==1)
	for _,mode in {"flowScore","endless","timeAttack"} do
		app:start(mode)
		checkMode()
		assert(scene.lens.Enabled and not scene.blocks)
		if mode=="flowScore" then
			controls:analog("rt",Vector3.new(0,0,1))
			controls.source="key"
			controls:analog("stick",Vector3.new(-0.4,0,0))
			waitFor("controller glyphs",function() return app.hud.source=="pad" end)
			controls:reset()
			controls.source="touch"
			waitFor("touch controls",function() return app.hud.source=="touch" end)
			controls.source="key"
		end
		move(if mode=="endless" then 12 else 3)
		if mode=="flowScore" then
			-- Carry a score through the real finish gate. The long test rides
			-- this whole valley in Time Attack and verifies the medal.
			local c,start,gate=r.course,r.course.start
			for _,g in c.gates do if g.finish then gate=g end end
			c.start={x=gate.x,z=gate.z+25,heading=0}
			r:reset()
			c.start=start
			r.s.speed,r.s.vz,r.s.score=23,-23,427
			controls.held.up=true
			ready("results")
			controls:reset()
			local result=resultText()
			assert(r.banked and r.best.flowScore>=427 and not r.pb and not r.result.medal)
			assert(result:find("score "..r.best.flowScore.." · best "..r.best.flowScore,1,true) and not result:find("medal"))
			app:command("confirm","key")
			ready("ride")
			assert(r.mode=="flowScore" and not r.result and r.s.z>-50 and r.best.flowScore>=427)
		elseif mode=="endless" then
			assert(r.generator and not r.streamFailure)
			report.endless=-r.s.z
			r.s.flow,r.s.stillness,r.s.speed,r.s.vx,r.s.vz=0,3.1,0,0,0
			ready("results")
			assert(resultText():find("best "..math.round(r.result.distance).." m",1,true))
			app:command("heavy","pad","ButtonB")
			ready("title")
		else
			assert(scene.meadow.pools==grass,"Returning to the descent rebuilt the meadow")
			report.cover=groundCover()
			testTrail()
		end
	end
	app.state="boot"
	report.pose=ridingPose()
	assert(report.pose.hand<.01 and report.pose.boot<.01,"Hand or foot detached during straight riding")
	assert(report.pose.span>.80 and report.pose.span<1.25,"Cape collapsed or stretched on slow frames")
	return game:GetService("HttpService"):JSONEncode(report)
end
print("CitadelBench client")
local ok,data=xpcall(trial,function(err)
	return debug.traceback(tostring(err)):gsub("\n"," ")
end)
game:GetService("ReplicatedStorage"):WaitForChild("BenchResult"):FireServer(if ok then data else "error: "..data)
]==]
-- Give Studio's place session a chance to finish initializing. Invoking the
-- test while the place is still opening can cause an early nil result.
task.wait(7)
local report=test:ExecutePlayModeAsync({})
print("CitadelBench report",report)
assert(type(report)=="string" and string.sub(report,1,1)=="{",tostring(report))
