-- Birds.ts supplies every roost, flight trajectory and wing beat. One mesh
-- carries all visible swallows, including the articulated wrists and keel.
local E = game:GetService("ReplicatedStorage").Engine
local new = require(E.lualib_bundle).__TS__New
local birds = require(E.render.objects.Birds)
local heights = require(E.world.types)
local cfg = require(E.config.look).CITADEL_PLACEMENT
local Mesh = require(script.Parent.Mesh)
local Flocks = {}
Flocks.__index = Flocks
local count = 96
local shape = birds:swallowGeometry()

local function build()
	local points,indices,byPoint={},{},{}
	for i=1,#shape.pos,3 do
		local p=Vector3.new(shape.pos[i],shape.pos[i+1],shape.pos[i+2])
		if not byPoint[p] then
			local wing=shape.part[i+1]
			local arm=math.min(0.46,math.abs(p.X))*wing
			local hand=math.max(0,math.abs(p.X)-0.46)*wing
			table.insert(points,{p=p,rise=0.32*arm-0.42*hand,flap=arm*0.9+hand*1.5})
			byPoint[p]=#points
		end
		table.insert(indices,byPoint[p])
	end
	local m,batch=Mesh.editable(),{}
	for i=1,count do
		local ids={}
		for j,v in points do ids[j]=m:AddVertex(v.p*128) end
		local color=m:AddColor(Color3.fromHex("E9EDFF"),1)
		local t={color,color,color}
		for j=1,#indices,3 do
			local f=m:AddTriangle(ids[indices[j]],ids[indices[j+1]],ids[indices[j+2]])
			m:SetFaceColors(f,t)
		end
		batch[i]={color=color,verts=ids}
	end
	return m,batch,points
end

local function perches(course)
	local result={}
	for _,item in course.placements do
		local name=item.asset
		if name~="gate" and name~="turretL" and name~="turretLB" then continue end
		local top=0
		for _,part in Mesh.prepare(name) do
			top=math.max(top,part.center.Y+part.size.Y*0.5)
		end
		table.insert(result,{x=item.x,y=item.y+item.sy*top,z=item.z,kind=if name=="gate" then "gate" else "turret"})
	end
	return result
end

function Flocks.new(parent)
	local mesh,batch,points=build()
	local part,packed=Mesh.animated(mesh,"Alpine swallows")
	part.Parent=parent
	return setmetatable({mesh=packed,batch=batch,points=points,part=part,visible=count,elapsed=0},Flocks)
end

function Flocks:reset(course,city)
	local flock=new(birds.Birds,300)
	local groups={}
	local function add(x,y,z,r,n,s,dy)
		table.insert(groups,{x=x,y=y,z=z,r=r,count=n,scale=s,dy=dy})
	end
	local scale=cfg.scale
	add(city.x+85*scale,city.y+300*scale,city.z+40*scale,70*scale,34,5.5,18)
	add(city.x+20*scale,city.y+380*scale,city.z+30*scale,45*scale,18,5,14)
	for _,u in course.updrafts do add(u.x,u.y1-20,u.z,u.r,10,0.7,5) end
	for z=-700,-2599,-380 do add(course:wallX(z)+20,course:wallBase(z)+45,z,14,4,0.6,6) end
	flock:setFlocks(groups)
	flock:setRoosts(function(_,k)
		local z=-k*birds.ROOST_STEP-11
		if not course:wallAt(z) then return end
		local h=math.abs(math.sin(k*12.9898)*43758.5453)%1
		local x,y=course:wallX(z),course:wallBase(z)+heights.MERLON_H
		if k%3==2 then
			return {x=x+heights.CLIFF_X-heights.WALL_X-3,y=y+14+h*16,z=z,outX=-1,outZ=0,count=6+math.round(h*4),scale=0.62}
		end
		return {x=x+0.4,y=y+0.3,z=z,outX=-1,outZ=0,count=7+math.round(h*5),scale=0.55}
	end)
	flock:setGround(function(_,x,z) return course:heightAt(x,z,1e9) end)
	-- Prewarming the two turret models here guarantees no content yields
	-- while the flight planner is enumerating landmarks mid-ride.
	for _,name in {"gate","turretL","turretLB"} do Mesh.prepare(name) end
	local last,pads
	flock:setPerches(function()
		if last~=course.placements then last=course.placements;pads=perches(course) end
		return pads
	end)
	self.flock,self.elapsed=flock,0
end

function Flocks:update(view,run,dt)
	self.elapsed+=dt
	if not run.snap and self.elapsed<1/36 then return end
	local flock=self.flock
	local eye=view.CFrame.Position
	flock.eye:set(eye.X,eye.Y,eye.Z)
	flock.hasEye=true
	flock:update(run.t,self.elapsed,run.draw,run.s.speed)
	self.elapsed=0
	local n,m=0,self.mesh
	self.part.CFrame=CFrame.new(eye)
	-- The original app appends nearby flybys after distant circlers.
	for i=flock.count,1,-1 do
		local x,y,z,rx,ry,rz,s,beat,fade=unpack(flock.poses[i])
		if fade<0.1 then continue end
		local p=Vector3.new(x,y,z)
		local _,visible=view:WorldToViewportPoint(p)
		if not visible then continue end
		local relative=p-eye
		local k=math.min(1,302/math.max(0.1,relative.Magnitude))
		local transform=CFrame.new(relative*k)*CFrame.fromOrientation(rx,ry,rz)
		n+=1
		local bird=self.batch[n]
		local radius=s*k*math.clamp(fade*2,0,1)
		for j,v in self.points do
			m:SetPosition(bird.verts[j],transform*((v.p+Vector3.yAxis*(v.rise+beat*v.flap))*radius))
		end
		if n==count then break end
	end
	for i=n+1,self.visible do
		for _,id in self.batch[i].verts do m:SetPosition(id,Vector3.zero) end
	end
	self.visible=n
end

return Flocks
