--!native
--!optimize 2
local sample = require(script.Parent.Field).height

-- A continuous low-detail copy of the whole descent sits beneath the
-- streamed surface. A camera on the lip of a jump can see all the way to
-- the city, even when the detailed tiles below are being replaced.
local Shapes=require(script.Parent.Shapes)
local Terrain=require(script.Parent.Terrain)
local Basin={}
Basin.__index=Basin
local grass,light=Color3.fromHex("164628"),Color3.fromHex("AABE49")
local shade,far=Color3.fromHex("184939"),Color3.fromHex("B1B4D7")
local mist=Color3.fromHex("CCC9FA")
local function smooth(a,b,x)
	local u=math.clamp((x-a)/(b-a),0,1)
	return u*u*(3-2*u)
end

local function section(course,x0,z0)
	local hf=course.hf
	local data=hf.h.data
	local vertex,_,quad,finish=Shapes.batch()
	local center=Vector3.new(x0+480,course:wallBase(z0-320),z0-320)
	local previous
	for j=0,64 do
		local z=z0-j*10
		local row={}
		local wall=course:wallX(z)
		local xWall=course:wallBase(z)
		for i=0,80 do
			local x=x0+i*12
			local h=sample(hf,data,x,z)
			local shadow,value=Terrain.light(hf,x,z,wall)
			local albedo=grass:Lerp(light,value):Lerp(shade,shadow)
			-- Tuck the coarse surface beneath sharp crests and the road.
			local floor=math.min(h,sample(hf,data,x+5,z),sample(hf,data,x-5,z),
				sample(hf,data,x,z+5),sample(hf,data,x,z-5))-2.7
			if x>wall-18 and x<wall+18 then floor=math.min(floor,xWall-2) end
			if x<hf.x0 then
				floor+=(x-hf.x0)*0.038
				albedo=albedo:Lerp(far,smooth(380,755,-x)*0.76)
			end
			if z< -3290 then
				local k=smooth(3290,3500,-z)
				-- The lower town is on a ledge at the Citadel's base.
				floor+=(23+math.noise(x/87,z/152)*4-floor)*k
				albedo=albedo:Lerp(mist,k*0.82)
			end
			local index=vertex(Vector3.new(x,floor,z)-center,albedo)
			row[i]=index
			if i>0 and previous then quad(previous[i-1],previous[i],index,row[i-1]) end
		end
		previous=row
	end
	local part=finish("Lower valley")
	return {part=part,center=center,size=part.Size}
end

function Basin.new(parent,course)
	if course.kind=="endless" then return nil end
	local self=setmetatable({hills={}},Basin)
	for i=0,6 do
		local d=section(course,-744,240-i*640)
		d.part.Parent=parent
		table.insert(self.hills,d)
	end
	return self
end

function Basin:draw(eye)
	for _,d in self.hills do
		local delta=d.center-eye
		-- Compress only wholly distant sections. Scaling a section that
		-- straddles the riding window puts the valley in front of the gates.
		local nearest=math.max(1,math.abs(delta.Z)-320)
		local scale=math.min(1,math.ceil(128*412/nearest)/128)
		if d.scale~=scale then d.part.Size=d.size*scale;d.scale=scale end
		d.part.CFrame=CFrame.new(if scale==1 then d.center else eye+delta*scale)
	end
end

return Basin
