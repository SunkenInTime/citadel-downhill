-- Run using the Studio CLI's RunScript task on a local copy of the place.
-- These test-only scripts are never saved into the exported game.
local test=game:GetService("StudioTestService")
local root=game:GetService("StarterPlayer").StarterPlayerScripts.Citadel
local hook,count=string.gsub(root.Source,"App%.new%(%)%:launch%(%)","local app")
assert(count==1,"Expected the regular client startup")
-- Give one loader its own empty cache and force the same nil result that
-- Studio returns when an editable image won't fit. Keep mesh creation real.
local starved=root.Mesh:Clone()
starved.Name="StarvedMesh"
local denied,replaced=starved.Source:gsub("assets:CreateEditableImage%([^%)]+%)","nil")
assert(replaced==1,"Expected one editable image allocator")
starved.Source=denied
starved.Parent=root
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
	local manifest=game.HttpService:JSONDecode(game.ReplicatedStorage.Manifest.Value)
	local chunks=manifest.meshes.rider
	assert(#chunks==#b.parts and #chunks>0)
	-- A skinned bike sharing a spatial cluster with the course can lag
	-- several metres behind its cape when the renderer rebuilds the cell.
	local bound=assert(b.model:FindFirstChild("Rig"))
	local cluster=bound:FindFirstChildOfClass("Humanoid")
	assert(cape.part.Parent==b.model and not cape.part:IsDescendantOf(bound),"Silk invalidates the skinned cluster")
	assert(cluster and not cluster.EvaluateStateMachine,"Rider should render independently of streamed scenery")
	local anchors,counted,bindings={},{},{}
	for i,part in b.parts do
		local chunk=chunks[i]
		assert(part.Parent==bound,"Detached rider material")
		local center=Vector3.new(unpack(chunk.center))
		assert(part.Name==chunk.id and chunk.finish and part:FindFirstChildOfClass("SurfaceAppearance"),"Missing rider material on "..part.Name)
		for _,id in chunk.joints do
			local name=mesh.bones[id]
			local joint=part:FindFirstChild(name)
			assert(joint and joint.CFrame==CFrame.identity,"Missing or shifted rest pose for "..part.Name.."."..name)
			table.insert(anchors,{bone=joint,name=name,point=(bind(name)-center)*studs})
			counted[name]=true
			bindings[name]={bone=joint,center=center}
		end
	end
	for _,name in {"Head","ForearmL","BootL","FrontWheel","RearWheel","Saddle","Lock0"} do
		assert(counted[name],"No rider geometry attached to "..name)
	end
	local hand=bind("ForearmL")+Vector3.new(.00439379,-.08236206,-.2655265)
	local grip=bind("ForkGroup")+Vector3.new(-.277,.153,-.078)
	local ankle,spindle=bind("BootL"),bind("PedalLeft")
	local t,span,count,fingers,feet,lap=0,0,0,0,0,0
	assert(#mesh.collar==cape.cols)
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
		end
		-- The mesh's local coordinates, including its centre, are the
		-- input to skinning. Inspect the transformed point on every piece.
		for _,a in anchors do
			local expected=b.root*rig[a.name]*bind(a.name)
			local actual=(a.bone.TransformedWorldCFrame*a.point)/studs
			assert((actual-expected).Magnitude<0.001,"Rider mesh separated at "..a.name)
		end
		-- The first render row must meet the jersey itself. The padded
		-- collider can be more than a hand's breadth outside the shirt.
		for k,stitch in mesh.collar do
			local onShirt=Vector3.zero
			for _,pin in stitch do
				local at=bindings[pin[1]]
				local localPos=(Vector3.new(pin[2],pin[3],pin[4])-at.center)*studs
				onShirt+=at.bone.TransformedWorldCFrame*localPos*pin[5]
			end
			local vertex=cape.verts[1+(k-1)*cape.sub]
			local sewn=cape.part.CFrame*(cape.mesh:GetPosition(vertex)*studs)
			lap=math.max(lap,(sewn-onShirt).Magnitude/studs)
		end
		assert(lap<.004,"Cape pulled away from the jersey")
		fingers=math.max(fingers,(rig.ForearmL*hand-rig.ForkGroup*grip).Magnitude)
		feet=math.max(feet,(rig.BootL*ankle-(rig.CrankGroup*spindle+Vector3.new(0,.081,.08))).Magnitude)
		if t>1 then
			span+=(c.pos[c.n-math.floor(c.cols/2)]-c.anchorPrev[2]).Magnitude
			count+=1
		end
		if i%12==0 then task.wait() end
	end
	assert(cape.skin and cape.skin.Parent==cape.part and cape.width==3*(cape.cols-1)+1)
	assert(cape.height==3*(cape.rows-1)+1 and #cape.mesh:GetVertices()==cape.width*cape.height)
	for row=0,cape.rows-1 do
		for col=0,cape.cols-1 do
			local id=cape.verts[row*3*cape.width+col*3+1]
			local a=cape.mesh:GetPosition(id)
			assert((a-cape.points[row*cape.cols+col+1]).Magnitude<.0001,"Silk lifted off the cloth simulation")
		end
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
	return {hand=fingers,boot=feet,span=span/count,attachments=#anchors,silk=#cape.verts,collar=lap}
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
			if patch.sweep then
				assert(patch.material:IsA("SurfaceAppearance") and patch.material.AlphaMode==Enum.AlphaMode.Transparency,
					"Missing the soft edge on "..patch.kind)
			else
				assert(patch.part.TextureContent.SourceType~=Enum.ContentSourceType.None,"Missing grass shells")
			end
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
	-- Read back one gate at a time before the terrain workers start.
	-- The second loader must not compete with the live streaming budget.
	local manifest=game.HttpService:JSONDecode(storage:WaitForChild("Manifest").Value)
	-- Read back the frozen gate. A mapped face needs a white multiplier
	-- with the atlas, but its own sun and shade when allocation fails.
	local function checkStone(loader,withAtlas)
		local assets=game:GetService("AssetService")
		local charts,ornaments=0,0
		local low,high=1,0
		local white=Color3.new(1,1,1)
		for i,item in loader.prepare("gate") do
			local part=item.part
			local map=manifest.meshes.gate[i].finish.lightmap
			if not map then continue end
			assert((part.TextureContent.SourceType~=Enum.ContentSourceType.None)==withAtlas,"Unexpected gate texture")
			if not withAtlas then assert(part.Material==Enum.Material.SmoothPlastic,"Coarse grain over the gate") end
			local mesh=assert(assets:CreateEditableMeshAsync(part.MeshContent,{FixedSize=true}))
			for _,face in mesh:GetFaces() do
				local colours,uv=mesh:GetFaceColors(face),mesh:GetFaceUVs(face)
				for i,id in colours do
					local colour=mesh:GetColor(id)
					if mesh:GetUV(uv[i]).Y>=map.chartV then
						charts+=1
						if withAtlas then assert(colour==white,"Double-lit gate") end
						low,high=math.min(low,colour.R),math.max(high,colour.R)
					elseif colour~=white then
						ornaments+=1
					end
				end
			end
			mesh:Destroy()
		end
		assert(charts>0 and ornaments>0,"Missing gate charts or ornament colours")
		if not withAtlas then assert(high-low>0.3,"Unshaded gate after image allocation failed") end
		return charts
	end
	local chartCorners=checkStone(require(script.Mesh),true)
	assert(checkStone(require(script.StarvedMesh),false)==chartCorners,"Missing gate faces under memory pressure")
	app=App.new()
	app:launch()
	local Ride,Pose=require(storage.Race.Ride),require(storage.Race.Pose)
	local Field=require(script.Field)
	local r,controls,scene=app.run,app.controls,app.scene
	local report={modes={},plots=0,lines=0,fields={},gateCorners=chartCorners}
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
	-- Reuse the real tile editor twice and read back both baked surfaces
	-- after the second write. Frozen content may renumber vertices, so
	-- compare the UV, tint and height at each physical corner.
	local function checkTileSnapshots()
		local grid=require(script.TileGrid)
		local assets=game:GetService("AssetService")
		local function build(n,split)
			local positions,colours,uv,weights={},{},{},{}
			for i=0,8 do
				local x,z=i%3,math.floor(i/3)
				positions[i+1]=Vector3.new(x,x*z*n,-z)
				colours[i+1]=Color3.new(x/2,n/2,z/2)
				uv[i+1]=Vector2.new(x/2,z/n)
				weights[i+1]=x/2
			end
			local spec=grid.new(3,3,false)
			if split then return grid.partition(spec,positions,colours,uv,weights,8) end
			return grid.part(spec,"Readback",positions,colours,uv)
		end
		local tiles={build(1),build(2)}
		local meadow,stone=build(1,true)
		assert(meadow and stone,"Missing side of the causeway")
		tiles[3],tiles[4]=meadow,stone
		local original={}
		for index,tile in tiles do
			local n=if index==2 then 2 else 1
			local mesh=assert(assets:CreateEditableMeshAsync(tile.MeshContent,{FixedSize=true}))
			local faces=mesh:GetFaces()
			assert(#faces==(if index>2 then 4 else 8),"Terrain lost a triangle")
			for _,face in faces do
				local key=0
				local colours,uv=mesh:GetFaceColors(face),mesh:GetFaceUVs(face)
				for i,id in mesh:GetFaceVertices(face) do
					local p=mesh:GetPosition(id)
					local x,z=math.round(p.X),-math.round(p.Z)
					assert(math.abs(p.Y-x*z*n)<.003,"Terrain snapshot changed under the rider")
					local expected=if tile==stone then Vector2.new(x/8,-z/8) else Vector2.new(x/2,z/n)
					assert((mesh:GetUV(uv[i])-expected).Magnitude<.002,"Terrain UVs shifted")
					key+=2^(x+3*z)
					local col=mesh:GetColor(colours[i])
					assert(math.abs(col.R-x/2)+math.abs(col.G-n/2)+math.abs(col.B-z/2)<.02,"Terrain colours shifted")
				end
				if index==1 then
					original[key]=true
				elseif index>2 then
					assert(original[key],"Replaced or doubled a triangle at the causeway seam")
					original[key]=nil
				end
			end
			mesh:Destroy()
			tile:Destroy()
		end
		assert(not next(original),"Hole at the causeway seam")
	end
	local function checkStationaryStream()
		-- Finish one real outer tile after the rider reaches its centre.
		-- Once it upgrades, the worker must stop without another plan.
		local shelf=Instance.new("Folder")
		local parent=Instance.new("Folder",shelf)
		local ground=require(script.Terrain).new(parent,r.course,false)
		ground:plan(Vector3.new(r.s.x,r.s.y,r.s.z))
		local job
		for _,candidate in ground.queue do
			if not candidate.distant and candidate.level==4 then job=candidate;break end
		end
		assert(job,"No coarse terrain to approach")
		ground.pending[job.key]=job
		ground:plan(Vector3.new(job.x*64+32,0,job.z*64+32))
		assert(ground.want[job.key].level==1,"Nearby tile did not request full detail")
		ground.pending[job.key]=nil
		ground.queue={job}
		task.spawn(function() ground:fill() end)
		waitFor("stationary terrain upgrade",function() return not ground.busy end)
		assert(not ground.failure and #ground.queue==0 and not next(ground.pending))
		assert(ground.tiles[job.key].level==1 and #parent:GetChildren()==1)
		shelf:Destroy()
	end
	local function skyCheck()
		local light=game.Lighting
		local matchSun=Vector3.new(unpack(require(storage.Engine.config.look).SUN_DIR)).Unit
		assert(light.GlobalShadows and light.Brightness>0 and light:GetSunDirection():Dot(matchSun)>.9999,
			"The rider and baked landscape use different suns")
		local sky=scene.sky.sky
		local yard=r.mode=="park"
		assert(sky.Parent==light and sky.Name==(if yard then "YardSky" else "ValleySky"))
		for _,side in {"Front","Left","Back","Right","Up","Down"} do
			assert(sky["Skybox"..side.."Content"].SourceType~=Enum.ContentSourceType.None,"Missing sky face "..side)
		end
		assert(scene.colour.Enabled~=yard and scene.bloom.Enabled~=yard,"Valley lighting applied to practice grid")
	end
	local function checkMode()
		ready("ride")
		skyCheck()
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
		-- The test coroutine can resume after more than one ground
		-- frame. Check the two stamps on either side of the actual gap.
		local jump=0
		for i=2,#tyre.marks do
			if tyre.marks[i].time==last and tyre.marks[i-1].time>last then
				jump=(tyre.marks[i-1].center-takeoff).Magnitude
				break
			end
		end
		assert(jump>5,string.format("Tyre gap %.2f m at %.3f (last %.3f, newest %.3f, prior %.3f)",
			jump,r.s.runTime,last,tyre.marks[1].time,tyre.marks[2].time))
		report.trailGap=jump
	end
	local function gateShadow()
		assert(r.course.hf.sun and scene.world:FindFirstChild("Cast stone",true),"Missing detailed valley shadows")
		local receivers={}
		for _,p in scene.world:GetDescendants() do
			if p.Name=="Cast stone" then
				local tile=p.Parent
				assert(tile.Name=="Ground" or tile.Name=="Causeway","Shadow detached from the ground")
				assert(not p.Archivable and not receivers[tile],"Duplicate shadow on one tile")
				receivers[tile]=true
			end
		end
		-- The shadow of the first arch crosses z = -320 m. Both mesh
		-- textures must see the same penumbra within the filtering margin.
		local sun=require(script.Mesh).sunlight
		local data=require(script.Data)
		local left,right=data.read("Sun_-2_-5"),data.read("Sun_-2_-6")
		local stride=sun.side*4
		local offset=(sun.side-2*sun.border)*stride
		local dark,light=0,0
		for i=3,2*sun.border*stride-1,4 do
			local a=buffer.readu8(left,i+offset)
			assert(a==buffer.readu8(right,i),"Split in the arch shadow")
			if a>120 then dark+=1 elseif a==0 then light+=1 end
		end
		assert(dark>sun.side and light>sun.side,"Lost the shadow or the opening beneath the first arch")
	end
	local function riderShadow()
		local cast=scene.shadow.cast
		assert(cast.part.Transparency<1 and cast.part:IsDescendantOf(workspace),"Missing ground shadow")
		local pixels=cast.image:ReadPixelsBuffer(cast.mask.offset,cast.mask.size)
		local coverage,soft=0,0
		for i=3,buffer.len(pixels)-1,4 do
			local a=buffer.readu8(pixels,i)
			if a>32 then coverage+=1 end
			if a>0 and a<255 then soft+=1 end
		end
		assert(coverage>100 and coverage<buffer.len(pixels)/8 and soft>40,"Missing or solid shadow silhouette")
		return buffer.tostring(pixels)
	end
	local function checkRims()
		local mask=require(script.SunMask)
		local mesh=require(script.Mesh)
		local rider=scene.rider
		local localMask=scene.shadow.cast.mask
		local pixels=localMask.image:ReadPixelsBuffer(localMask.offset,localMask.size)
		local size=localMask.size.X
		local center=rider.root*Vector3.new(0,0.92,0)
		-- The live wheel should be hollow, even after texture filtering.
		-- Sample both rings in the same world pose as the displayed skin.
		for _,name in {"RearWheel","FrontWheel"} do
			local hub=Vector3.new(unpack(mesh.nodes[name].offset))
			local frame=rider.root*rider.rig[name]
			local function ring(radius)
				local sum=0
				for i=1,32 do
					local a=i*math.pi/16
					local p=frame*(hub+Vector3.new(0,math.sin(a),math.cos(a))*radius)-center
					local x=math.floor((0.5+p:Dot(mask.east)/mask.span)*size)
					local y=math.floor((0.5-p:Dot(mask.up)/mask.span)*size)
					sum+=buffer.readu8(pixels,4*(y*size+x)+3)
				end
				return sum/32
			end
			local rim,inside=ring(0.32),ring(0.19)
			assert(rim>115 and rim>inside+25,string.format("%s lost its spokes and rim (%.1f, %.1f)",name,rim,inside))
		end
	end
	local function checkBar()
		local blocks=scene.blocks
		assert(blocks.parent:FindFirstChild("Practice shadows"),"No projected ramp shadows")
		local moving=assert(blocks.moving,"No moving practice shadows")
		local model
		for _,p in blocks.props do if p.item.kind=="hurdle" then model=p break end end
		local item=assert(model,"Missing hurdle").item
		local hit,success=item.hit,item.success
		local function extent(t)
			blocks:update(t,item.z)
			local left=math.huge
			for _,id in model.shadow.ids do
				local p=moving.mesh:GetPosition(id)
				assert(math.abs(p.Y-blocks.course.hf:heightAt(p.X,p.Z))<0.09,"Floating hurdle shadow")
				left=math.min(left,p.X)
			end
			return item.x-left
		end
		item.hit,item.success=0,false
		local upright,fallen=extent(0),extent(0.2)
		item.hit,item.success=hit,success
		assert(upright>5 and upright>fallen+0.55 and math.abs(extent(0)-upright)<0.01,"Bar shadow missed a hit or reset")
		blocks:update(r.s.runTime,r.s.z)
	end
	-- Pedal from rest just like a first ride. Cross the fixed measurement
	-- line used by the web test instead of estimating time to touchdown.
	local function measureJump()
		local rest=riderShadow()
		checkRims()
		local start=r.s.z
		local airborne,onRamp=false,false
		controls:down("W","up","key")
		waitFor("landing",function()
			airborne=airborne or r.s.mode=="air"
			local shadow=scene.shadow
			if shadow.cast.hasDeck and shadow.hit.deck then
				onRamp=true
				local cast=shadow.cast
				local base=cast.part.Position/require(script.Units).studs
				local high=-math.huge
				for _,id in cast.deck.ids do high=math.max(high,base.Y+cast.m:GetPosition(id).Y) end
				assert(high>shadow.hit.h-0.3,"Shadow sank below the ramp")
			end
			if r.draw.air>0.5 then assert(shadow.base.part.Transparency==1,"Contact shadow stuck in the air") end
			assert(r.s.runTime<10,"Ramp not reached at "..r.s.z.." in "..r.s.mode)
			return start-r.s.z>=61
		end)
		controls:up("W")
		assert(onRamp,"No shadow on ramp")
		local distance=r.jumps[r.spot]
		assert(airborne and r.s.mode=="ground" and distance and distance>10,
			"No completed jump at "..r.s.z.." in "..r.s.mode.." ("..app.feedback.readout..")")
		assert(app.feedback.readout==string.format("Last jump  %.1f m",distance))
		assert(riderShadow()~=rest,"Shadow did not follow rider and cape through the jump")
		print("CitadelBench landing",distance,r.s.runTime)
		return distance
	end

	ready("title")
	skyCheck()
	gateShadow()
	assert(scene.world:FindFirstChild("Meadow grain",true),"Missing terrain finish")
	assert(scene.clouds and scene.world:FindFirstChild("Passing light",true),"Missing moving light on the meadow")
	checkTileSnapshots()
	-- Both the airship fabric and the water use geometry animated by the
	-- regular draw path. Catch a detached rig or a failed material upload.
	do
		local mesh=require(script.Mesh)
		local flag
		for _,ship in scene.sky.ships do
			if not ship.shown then continue end
			assert(ship.body:IsDescendantOf(workspace) and ship.body:FindFirstChildOfClass("Humanoid"))
			assert(#ship.parts==#mesh.prepare("shipHull")+#mesh.prepare(ship.name)+#mesh.prepare(ship.name.."Flag"))
			for id,station in mesh.pennants do
				if station[1]<=0 then continue end
				assert(ship.pins[id] and ship.pins[id]:IsDescendantOf(ship.body),"Detached airship ribbon")
				flag=ship.pins[id]
			end
			break
		end
		assert(flag,"No moving pennants over the valley")
		local start=flag.Transform
		waitFor("airship flags",function() return flag.Transform~=start end)
		local water=scene.root:FindFirstChild("Bridal falls",true)
		assert(water and water:FindFirstChild("Whitewater"),"Missing waterfall material")
		assert(water.Whitewater.AlphaMode==Enum.AlphaMode.Transparency and water.Whitewater.EmissiveStrength>0)
	end
	-- Exercise a dense fly-by, the next wingbeat and a sudden turn away.
	-- Read the live mesh, including the last slot and a retired pose.
	do
		local birds=scene.flocks
		local view={CFrame=CFrame.identity,ViewportSize=Vector2.new(1600,900),FieldOfView=60}
		local poses={}
		for i=1,300 do
			poses[i]={i%20-10,math.floor(i/20)-7,if i<=150 then -80 else -400,0,0,0,1,0,1}
		end
		local first,final=birds.batches[1],birds.batches[#birds.batches]
		local last=final.verts[#final.verts]
		birds:draw(view,poses,#poses)
		assert(final.mesh:GetPosition(last).Z < -79,"Dense flock lost its last bird")
		local w=assert(table.find(birds.ptX,1))
		local wing=first.verts[w]
		local start=first.mesh:GetPosition(wing)
		poses[300][8]=0.5
		poses[300][9]=0.4
		birds:draw(view,poses,#poses)
		local moved=first.mesh:GetPosition(wing)
		assert(moved.Y>start.Y+0.3 and moved.X==start.X,"Distant wing skipped a beat or shrank while fading")
		assert(math.abs(first.mesh:GetColorAlpha(first.colors[1][1])-0.4)<0.01,"Wing did not fade")
		birds:draw(view,poses,1)
		assert(first.mesh:GetPosition(wing).Z < -79,"Lost the last visible bird")
		assert(first.mesh:GetPosition(first.verts[w+birds.nPts])==Vector3.zero,"Left a retired wing in a partial batch")
		assert(final.mesh:GetPosition(last)==Vector3.zero,"Left a retired batch in view")
		view.CFrame=CFrame.Angles(0,math.pi,0)
		birds:draw(view,poses,#poses)
		assert(first.mesh:GetPosition(wing)==Vector3.zero and final.mesh:GetPosition(last)==Vector3.zero,"Old flock left in view")
		birds:draw(workspace.CurrentCamera,birds.flock.poses,birds.flock.count)
	end
	local shutter=require(script.Shutter).new()
	local actor={x=0,y=-.9,z=-5,vx=0,vy=0,vz=-31}
	assert(shutter:frame(CFrame.identity,actor,60)>0)
	local close,keep=shutter:stroke(Vector3.new(.2,0,-5))
	local below,far=shutter:stroke(Vector3.new(.2,-1,-13))
	local corners=shutter:stroke(Vector3.new(4,-1,-1))
	local limit=require(storage.Engine.config.giLook).MOTION_BLUR.maxFrac*2*math.tan(math.rad(30))
	assert(keep==0 and close.Magnitude==0 and far==1 and below.Magnitude>0,"Shutter follows an airborne rider onto the ground")
	assert(corners.Magnitude>0 and corners.Magnitude<limit and corners.Z==0,"Shutter extends outside the image plane cap")
	actor.vz=0
	assert(shutter:frame(CFrame.Angles(0,1,0),actor,60)==0,"Turning in place blurred the meadow")
	local grass=assert(scene.grass,"Missing title meadow")
	do
		local exposure=require(script.Exposure)
		local template=require(script.Blades).template("flower",1)
		local image=template:FindFirstChildOfClass("SurfaceAppearance").ColorMapContent.Object
		local function alpha(y)
			return buffer.readu8(image:ReadPixelsBuffer(Vector2.new(4,y),Vector2.one),3)
		end
		exposure.update(1)
		local stem,disc,petals=alpha(5),alpha(15),alpha(26)
		exposure.update(0)
		assert(stem<petals and petals<disc and disc<alpha(15),"Flower disc and petals lost to shutter fade")
	end
	for _,asset in {"parapet","cairn"} do
		local stone=manifest.meshes[asset][1].finish
		assert(stone and stone.normal and stone.overlay,"Missing relief on "..asset)
	end
	local styles={}
	for _,chunks in manifest.meshes do
		for _,chunk in chunks do
			if chunk.finish then styles[chunk.id]=chunk.finish end
		end
	end
	local finishes,litStone=0,0
	for _,part in scene.root:GetDescendants() do
		local style=styles[part.Name]
		if style and part:IsA("MeshPart") then
			local skin=part:FindFirstChildOfClass("SurfaceAppearance")
			if style.lightmap then
				-- SurfaceAppearance masks the diffuse atlas on these parts.
				assert(not skin and part.Material==Enum.Material.Limestone
					and part.TextureContent.SourceType~=Enum.ContentSourceType.None,"Lost sun map on "..part.Name)
				litStone+=1
			else
				assert(skin and skin.Name==style.id,"Lost surface maps on "..part.Name)
			end
			finishes+=1
		end
	end
	assert(finishes>#scene.rider.parts,"No stone materials on the title screen")
	assert(litStone>0,"No shaded arches in the valley")
	report.surfaces=finishes
	local function checkArches()
		local structures=scene.structures
		local distant=false
		local near
		for p,model in structures.visible do
			if p.asset~="gate" then continue end
			local veil=assert(model:FindFirstChild("Valley light"),"Missing atmospheric light at "..p.z)
			assert(veil.DepthMode==Enum.HighlightDepthMode.Occluded and veil.OutlineTransparency==1,
				"Distant arches must not show through hills or draw an outline")
			local cloth=assert(model:FindFirstChild("Standards"),"Missing standards at "..p.z)
			assert(cloth.TextureContent.SourceType~=Enum.ContentSourceType.None,"Undyed gate cloth")
			if p.z < -365 then
				local arch
				for _,part in model:GetChildren() do
					local style=styles[part.Name]
					if style and style.lightmap then arch=part end
				end
				assert(arch and arch.TextureContent.SourceType~=Enum.ContentSourceType.None,
					"Missing stone on the next arch")
				distant=true
			else
				near=cloth
				local verge=assert(require(script.Mesh).sunlight.verges[tostring(math.round(p.z))])
				local part=assert(model:FindFirstChild(verge.."1"),"Missing grass at the first arch")
				assert(part.DoubleSided and not part.CanCollide,"Incorrect grass on the riding line")
			end
		end
		assert(near and distant,"Cannot see the next arch from the start")
		local regalia=structures.regalia
		local item=assert(regalia.flags[near])
		local eye=near.Position/require(script.Units).studs
		local mesh=item.mesh
		assert(#mesh:GetVertices()==2*13*31,"Incomplete cloth on the first arch")
		local function ends(t)
			regalia:update(t,eye)
			return mesh:GetPosition(item.vertices[7]),mesh:GetPosition(item.vertices[397])
		end
		local top,hem=ends(3.25)
		local fixed,wave=ends(3.7)
		assert(top==fixed and (hem-wave).Magnitude>0.001,"Expected a pinned seam and a free hem")
	end
	local gui=app.hud.gui
	local origin=game:GetService("GuiService"):GetGuiInset()
	assert((gui.AbsoluteSize-workspace.CurrentCamera.ViewportSize).Magnitude<2
		and (gui.AbsolutePosition+origin).Magnitude<2,
		"Touch controls and projected labels use different screen origins")
	app:command("up","key")
	app:command("confirm","key")
	checkMode()
	assert(r.spot==2 and r.waiting and r.route=="yard" and not scene.lens.Enabled)
	checkBar()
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
		if mode=="timeAttack" then checkArches() end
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
			checkStationaryStream()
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
