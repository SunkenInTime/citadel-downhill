--!optimize 2
local Blades = require(script.Parent.Blades)
local Terrain = require(script.Parent.Terrain)
local Meadow = {}
Meadow.__index = Meadow
local white = Color3.new(1, 1, 1)
local coolShade = Color3.fromRGB(72, 159, 235)
local flowerShade = Color3.fromRGB(142, 158, 255)
local under = Color3.fromRGB(64, 102, 124)
local function hash(x, z) return math.floor(x) * 1048576 + math.floor(z) end

function Meadow.new(parent, course)
	local self = setmetatable({
		course = course, parent = parent, active = {}, pools = {other={}}, track = {},
		last = Vector3.one * 1e6, gaze = Vector3.zero, nextWind = 0, nextClean = 0,
	}, Meadow)
	-- Set up fixed skinned buffers once. Moving a MeshPart holding thousands
	-- of weighted leaves stalls skinning of the rest of the scene. The bone
	-- transforms already interpolate the ground, so they carry translation.
	for pool,count in {near=35,middle=38,flower=72,other=72,buttercup=26,far=77} do
		local template=Blades.template(if pool=="other" then "flower" else pool, if pool=="other" then 2 else 1)
		self.pools[pool]=table.create(count)
		for _=1,count do
			local item=template:Clone()
			item.CFrame=CFrame.new(0,-180,0)
			item.Parent=parent
			table.insert(self.pools[pool],item)
		end
	end
	return self
end

local function blooms(x,z)
	local puff = math.noise(x/9.1,z/8.2,1.2)*0.66+math.noise(x/3.9,z/4.2,2.7)*0.34
	return math.clamp(0.58 + puff*1.93,0,1)
end

local function place(self, kind, x, z)
	local field = self.course.hf
	local crop = field:mapAt(x, z, 0)
	if crop < 0.12 then return false end
	local flower = kind == "flower" or kind == "buttercup"
	local random = math.noise(x * 0.069, z * 0.073, 0.5)
	local variant = if kind=="flower" and random>0 then 2 else 1
	local pool = if variant == 2 then "other" else kind
	local part = table.remove(self.pools[pool])
	if not part and flower then
		pool=if pool=="other" then "flower" else "other"
		part=table.remove(self.pools[pool])
	end
	if not part then return nil end
	local turn = if flower then 0 else math.floor(random*50)%2*math.pi
	local y = field:heightAt(x, z)
	local frame = CFrame.new(x, y, z) * CFrame.Angles(0, turn, 0)
	local shade, value = Terrain.light(field, x, z, self.course:wallX(z))
	local tint = if flower then Color3.fromRGB(190,201,219):Lerp(white,value):Lerp(flowerShade,shade)
		else under:Lerp(white, value):Lerp(coolShade, shade)
	local delta=frame+Vector3.yAxis*180
	local roots = {}
	for _, bone in part:GetChildren() do
		local p = frame:PointToWorldSpace(bone.CFrame.Position)
		local h = field:heightAt(p.X, p.Z)
		local amount = field:mapAt(p.X, p.Z, 0)
		local _,tall = Terrain.stand(p.X,p.Z)
		local drop = (1-amount)*0.56+(0.78-tall)*0.16
		local scatter = math.noise(p.X * 0.45, p.Z * 0.45, 0.187)
		if kind == "far" then drop += 0.05 + scatter * 0.1 end
		if flower then
			local mass = field:mapAt(p.X, p.Z, if kind == "flower" then 1 else 2)
			drop += (1-math.max(blooms(p.X,p.Z),math.min(1,mass*1.75))) * 0.61 + math.max(0,scatter*0.48)
		end
		if kind == "middle" then drop -= 0.018 end
		local y0 = h - y - drop
		local at=bone.CFrame:Inverse()*delta*bone.CFrame*CFrame.new(0,y0,0)
		bone.Transform=at
		if kind ~= "far" then
			table.insert(roots, { bone = bone, at = at, phase = 0.58 * p.X + 0.32 * p.Z,
				noise = 0.72 * p.Z - p.X, key = hash(math.round(p.X), math.round(p.Z)) })
		end
	end
	part.Color=tint
	return { part = part, roots = roots, kind = kind, pool = pool, tint = tint, x = x, z = z }
end

function Meadow:plan(view)
	local eye, direction = view.Position, view.LookVector
	if (eye - self.last).Magnitude < 2 and direction:Dot(self.gaze) > 0.98 then return end
	self.last, self.gaze = eye, direction
	local field = self.course.hf
	local want, todo = {}, {}
	local function request(kind, x, z)
		local key = kind .. hash(x, z)
		want[key] = true
		if self.active[key] == nil then table.insert(todo, { key, kind, x, z }) end
	end
	local x0, z0 = math.floor(eye.X / 8) * 8, math.floor(eye.Z / 8) * 8
	for j = -8, 8 do
		local z = z0 + 8 * j + 4
		for i = -8, 8 do
			local x = x0 + 8 * i + 4
			local dx, dz = x - eye.X, z - eye.Z
			local distance = math.sqrt(dx * dx + dz * dz)
			if distance > 62 or dx * direction.X + dz * direction.Z < distance * 0.29 - 7 then continue end
			if distance < 32 then
				request("middle", x, z)
				for _, u in { -2, 2 } do for _, v in { -2, 2 } do
					local d2 = (dx + u) ^ 2 + (dz + v) ^ 2
					if d2 <= 13.8 ^ 2 then request("near", x + u, z + v) end
					local flowers = field:mapAt(x + u, z + v, 1)
					local bank = field:mapAt(x + u, z + v, 2)
					if flowers > 0.09 or bank > 0.48 or (d2 < 30^2 and blooms(x+u,z+v)>0.5) then
						request(if bank > 0.67 and flowers < 0.08 then "buttercup" else "flower", x + u, z + v)
					end
				end end
			else
				request("far", x, z)
			end
		end
	end
	for key, patch in self.active do
		if not want[key] then
			if patch then
				for _, b in patch.part:GetChildren() do b.Transform=CFrame.identity end
				table.insert(self.pools[patch.pool], patch.part)
			end
			self.active[key] = nil
		end
	end
	for _, job in todo do self.active[job[1]] = place(self, job[2], job[3], job[4]) end
end

function Meadow:land(s,t,force)
	local x0,z0=math.floor(s.x),math.floor(s.z)
	local radius=0.86+force*1.32
	for x=x0-2,x0+3 do for z=z0-2,z0+3 do
		local k=1-((x-s.x)^2+(z-s.z)^2)/(radius*radius)
		local id=hash(x,z)
		if k>0 then self.track[id]=math.max(self.track[id] or t,t+force*k*3.2) end
	end end
end

function Meadow:update(view, rider, t)
	self:plan(view)
	if rider.mode == "ground" and rider.speed > 1 then
		local x0, z0 = math.floor(rider.x), math.floor(rider.z)
		for x = x0, x0 + 1 do for z = z0, z0 + 1 do
			local d = math.sqrt((rider.x - x)^2 + (rider.z - z)^2)
			local key = hash(x, z)
			if d < 0.85 then self.track[key] = math.max(self.track[key] or t, t + 2.4 * (1 - d)) end
		end end
	end
	if t >= self.nextClean then
		self.nextClean = t + 1
		for key, stamp in self.track do if stamp < t then self.track[key] = nil end end
	end
	if t < self.nextWind then return end
	self.nextWind = t + 1 / 35
	local eye = view.Position
	for _, patch in self.active do
		if not patch or patch.kind == "far" then continue end
		local d2 = (patch.x - eye.X) ^ 2 + (patch.z - eye.Z) ^ 2
		if d2 > 34 ^ 2 then continue end
		if patch.kind=="near" or patch.kind=="middle" then
			local shade=math.clamp((9-math.sqrt(d2))/5,0,1)
			patch.part.Color=patch.tint:Lerp(Color3.fromRGB(96,136,142),shade*0.56)
		end
		local fade = if patch.kind == "near" then math.clamp((math.sqrt(d2) - 9) / 4, 0, 1)
			else math.clamp((math.sqrt(d2) - 18) / 14, 0, 1)
		for _, r in patch.roots do
			local pushed = math.clamp(((self.track[r.key] or 0) - t) * 0.75, 0, 1)
			local wave = math.sin(t * 2.6 + r.phase)
			local flutter = math.sin(t * 5.1 + r.noise)
			local wind = 0.13 + 0.11 * wave + 0.048 * flutter
			r.bone.Transform = r.at * CFrame.new(0, -0.21 * pushed - (0.18 + 0.08 * math.sin(r.noise * 0.58)) * fade, 0) * CFrame.Angles(0.075 * flutter, 0, wind + pushed * 0.65)
		end
	end
end

return Meadow
