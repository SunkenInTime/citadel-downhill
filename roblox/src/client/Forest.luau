-- Local points repeat down the Endless course. Each tree belongs to the
-- same projection as its root, so it never floats above distant slopes.
local Mesh = require(script.Parent.Mesh)
local raw = require(script.Parent.Data).read("Spruces")
local data = game:GetService("HttpService"):JSONDecode(buffer.tostring(raw))
local Forest = {step=data.period/100}
local sites = {}
local function index(points,rim)
	for i=1,#points,5 do
		local x,z=points[i],points[i+1]
		local k=math.floor(z/Forest.step)
		local group=sites[k%100] or {}
		local scale=points[i+3]
		table.insert(group,{
			x=x,z=z%Forest.step,theta=points[i+2],turn=math.floor(k/100),
			name=if rim then "spruce" else "pine"..(math.floor(i/5)%3+1),
			scale=if rim then Vector3.new(points[i+4],scale,points[i+4]) else Vector3.one*scale,
			bury=if rim then 0.25+scale*0.25 else scale*1.1,
		})
		sites[k%100]=group
	end
end
index(data.rim,true)
index(data.far,false)

function Forest.add(course,model,x0,z0,span)
	if x0>=-170 then return end
	for sector=math.floor(z0/Forest.step),math.floor((z0+span)/Forest.step) do
		local rows=sites[sector%100]
		if not rows then continue end
		for _,site in rows do
			local z=sector*Forest.step+site.z
			if z<z0 or z>=z0+span or site.x<x0 or site.x>=x0+span then continue end
			local yaw=site.theta+(math.floor(sector/100)-site.turn)*2.39996
			local h=course.hf:heightAt(site.x,z)+math.min(0,site.x-course.hf.x0)*0.035
			local cf=CFrame.new(site.x,h-site.bury-1.7,z)*CFrame.Angles(0,yaw,0)
			Mesh.place(site.name,model,cf,site.scale)
		end
	end
end
return Forest
