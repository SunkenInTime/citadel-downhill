--!native
--!optimize 2
-- Kit placements are the same records the simulator indexes. Even in Endless
-- a new chunk gets its geometry from the live generator, never a second layout.
local Mesh = require(script.Parent.Mesh)
local Strata = require(script.Parent.Strata)
local Shapes = require(script.Parent.Shapes)
local Ledges = require(script.Parent.Ledges)
local Structures = {}
Structures.__index = Structures
local Regalia = require(script.Parent.Regalia)

local vine
local function hangingGarden()
	local vertex, tri, quad, finish = Shapes.batch()
	local random = Random.new(57)
	local shade, green, sage = Color3.fromHex("0E2A2B"), Color3.fromHex("235139"), Color3.fromHex("799F40")
	for i = 1, 320 do
		local z = random:NextNumber(-23.95, 0)
		local y = 12.67 - random:NextNumber(0, 1.5)
		local l = (1.3 + math.noise(z / 3, 0.8) * 1.6) * random:NextNumber(0.4, 3.4)
		local a = Vector3.new(-0.82, y + 0.3, z)
		local b = Vector3.new(-0.42, y - l, z + random:NextNumber(-0.4, 0.4))
		local w = Vector3.zAxis * random:NextNumber(0.04, 0.19)
		local color = green:Lerp(sage, random:NextNumber(0, 0.43))
		tri(vertex(a + w, color), vertex(a - w, shade), vertex(b, green))
		for j = 1, 4 do
			local p = a:Lerp(b, random:NextNumber()) - Vector3.xAxis * 0.08
			local h = Vector3.yAxis * random:NextNumber(0.05, 0.21)
			quad(vertex(p + h, color), vertex(p + w, color), vertex(p - h, shade), vertex(p - w, green))
		end
	end
	return finish("Hanging garden")
end

local function place(self, p)
	-- A streamed wall has its own bones for the grade and flags. Adding
	-- them to the meadow's skeleton stalls the renderer on every new bay.
	local parent = Instance.new("Model")
	parent.Name = p.asset
	Mesh.kit(p, parent)
	local f = CFrame.new(p.x, p.y, p.z) * CFrame.Angles(0, p.rotY, 0)
	local wall=string.sub(p.asset,1,4)=="wall"
	if wall or p.asset=="gate" or p.asset=="turretL" or p.asset=="turretLB" then
		self.regalia:mount(p,parent,f)
	end
	if p.asset=="wallC" then
		local grille=table.clone(p)
		grille.asset="grille"
		Mesh.kit(grille,parent)
	end
	if wall and not p.corner then
		vine = vine or hangingGarden()
		local moss = vine:Clone()
		moss.CFrame = f * CFrame.new(0,12.7,0) * CFrame.Angles(math.atan(p.shear),0,0) * CFrame.new(0,-12.7,0)
		moss.Parent = parent
	end
	return parent
end

function Structures.new(parent, course)
	-- These facades face different directions. Prepare both before the first
	-- sprint instead of decoding the next gate as it crosses the draw range.
	Mesh.prepare("gateSun")
	Mesh.prepare("gateShade")
	return setmetatable({ parent = parent, course = course, visible = {}, projected = {}, parts = {}, transforms = {}, rings = {}, regalia = Regalia.new(course) }, Structures)
end

-- Continue the walls across the valley behind the active course. These
-- are the same bays and towers at skyline detail, without the moving cloth
-- or climbing plants. Their near replacements are ready before the swap.
local vistas = {gate=true,wall=true,wallB=true,wallC=true,turretL=true,turretLB=true,turretS=true,aqueduct=true}
local function panorama(p,cliff)
	local out=Instance.new("Folder")
	out.Name="Distant "..p.asset
	local frame=CFrame.new(p.x,p.y,p.z)*CFrame.Angles(0,p.rotY,0)
	if not cliff then frame*=CFrame.Angles(math.atan(p.shear),0,0) end
	Mesh.place("vista_"..p.asset,out,frame,Vector3.new(p.sx,p.sy,p.sz))
	return out
end

local function project(folder,course,p,far,cliff)
	local pos = Vector3.new(p.x,p.y,p.z)
	if not far then
		local shelves = Ledges.place(folder,course,p)
		if shelves then Ledges.move(shelves,CFrame.new(pos)*CFrame.Angles(0,p.rotY,0),1) end
	end
	local group = {pos=pos,scale=1,items={},distant=far,cliff=cliff}
	for _,part in folder:GetChildren() do
		local cf=part.CFrame
		local profile=if cliff then Strata.fit(course,p,part) else nil
		table.insert(group.items,{part=part,size=part.Size,pos=cf.Position,rot=cf.Rotation,profile=profile})
	end
	return group
end

function Structures:build(point,streaming)
	local start = os.clock()
	local c = self.course
	local z = math.floor(point.Z / 20) * 20
	self.last = z
	local want = {}
	for _, p in c.placements do
		local cliff = string.sub(p.asset, 1, 5) == "cliff"
		local ahead = z - p.z
		if ahead>(if cliff then 2160 else 1200) or ahead< -178 then continue end
		local distant=if cliff then ahead>math.max(930,798*p.sy) and p.asset~="cliff" else ahead>365
		if distant and not cliff and not vistas[p.asset] then continue end
		want[p] = true
		local wasDistant=self.projected[p] and self.projected[p].distant or false
		if not self.visible[p] or wasDistant~=distant then
			if streaming and os.clock()-start>0.0015 then
				task.wait()
				start = os.clock()
			end
			if not self.parent.Parent then return end
			local folder = if distant then panorama(p,cliff) else place(self,p)
			local group = if cliff or distant then project(folder,c,p,distant,cliff) else nil
			if not self.parent.Parent then folder:Destroy(); return end
			if self.visible[p] then self.visible[p]:Destroy() end
			self.projected[p] = group
			self.visible[p] = folder
			folder.Parent = self.parent
		end
	end
	for p, folder in self.visible do
		if not want[p] then folder:Destroy(); self.visible[p] = nil; self.projected[p] = nil end
	end
	for _, r in c.rings do
		if math.abs(z - r.z) < 230 and not self.rings[r] then
			self.rings[r] = Shapes.ring(self.parent,r)
		end
	end
	for r, part in self.rings do
		if math.abs(z - r.z) > 270 then part:Destroy(); self.rings[r] = nil end
	end
end

-- Only the far corridor is projected inside the sky. Each rock and its
-- waterfall share one scale, so seams stay aligned as the camera climbs.
function Structures:horizon(eye)
	local parts,frames = self.parts,self.transforms
	local n=0
	local cam=workspace.CurrentCamera
	local forward=cam.CFrame.LookVector
	local right=cam.CFrame.RightVector
	local size=cam.ViewportSize
	local cone=math.tan(math.rad(cam.FieldOfView*0.5))*size.X/math.max(size.Y,1)
	for _,g in self.projected do
		local rel=g.pos-eye
		local d=math.max(1,vector.magnitude(rel))
		if g.scale==1 and d<320 then continue end
		-- A crest can fill the whole view while its base is below the
		-- frustum. Cull laterally only, including a full tile of overlap.
		local margin=if g.cliff then 450 else 72
		local ahead=vector.dot(rel,forward)
		if ahead < -margin or math.abs(vector.dot(rel,right))>math.max(ahead,0)*cone+margin then continue end
		-- Preserve front-to-back ordering where buttresses overlap.
		local depth=if not g.cliff then math.min(d,384+math.clamp((d-384)*0.088,0,64))
			elseif d<320 then d else 320+354*(1-math.exp((320-d)/354))
		local k=math.min(1,math.round(256*depth/d)/256)
		local resize=k~=g.scale
		if not resize and k==1 then continue end
		g.scale=k
		local shift=eye*(1-k)
		for _,item in g.items do
			if resize then
				item.part.Size=item.size*k
				if item.profile then Strata.scale(item.profile,k) end
			end
			n+=1
			parts[n]=item.part
			frames[n]=item.rot+(item.pos*k+shift)
		end
	end
	for i=n+1,#parts do parts[i]=nil;frames[i]=nil end
	if n>0 then workspace:BulkMoveTo(parts,frames,Enum.BulkMoveMode.FireCFrameChanged) end
end

function Structures:update(point, rider, eye, time)
	if self.failure then error(self.failure) end
	Ledges.flow(time)
	self.regalia:update(time,eye)
	self:horizon(eye)
	if not self.busy and (not self.last or math.abs(point.Z - self.last) > 22) then
		self.busy = true
		task.defer(function()
			local ok,err=xpcall(self.build,debug.traceback,self,point,true)
			self.busy = false
			if not ok then self.failure=err end
		end)
	end
	for r, part in self.rings do
		Shapes.wind(part,r,eye,time,rider.collectedRings:has(r))
	end
end

return Structures
