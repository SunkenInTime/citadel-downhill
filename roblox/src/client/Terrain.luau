--!optimize 2
-- Resample the same triangular surface the wheels contact. The moving window
-- has one vertex per metre under the rider and progressively coarser distant tiles.
local Mesh = require(script.Parent.Mesh)
local Forest = require(script.Parent.Forest)
local Terrain = {}
Terrain.__index = Terrain
local tile = 64
local stands = require(script.Parent.Data).read("Stands")
local cs, sn = math.cos(0.41), math.sin(0.41)
local normal = {}
local textures = {}
local gray, gold, warm = Color3.fromHex("44497D"), Color3.fromHex("DAB468"), Color3.fromHex("ECE4D3")
local cool, hot = Color3.fromHex("153C23"), Color3.fromHex("CADB4E")
local dark, teal = Color3.fromHex("10332F"), Color3.fromHex("29635A")
local blue = Color3.fromHex("7791DE")
local function clamp(x) return math.clamp(x, 0, 1) end

local function texture(kind)
	if textures[kind] then return textures[kind] end
	local grid = kind=="Grid"
	local n = if grid then 500 else 1024
	local image = assert(game:GetService("AssetService"):CreateEditableImage({ Size = Vector2.new(n, n) }))
	local pixels
	if grid then
		pixels = buffer.create(n*n*4)
		for z=0,n-1 do for x=0,n-1 do
			local major = x==0 or z==0 or x==n-1 or z==n-1
			local minor = x%100<=1 or z%100<=1
			buffer.writeu32(pixels,4*(z*n+x),if major then 0xffc39a76 elseif minor then 0xffd8c0ab else 0xfffbf4f0)
		end end
	else
		pixels = require(script.Parent.Data).read("Sward")
	end
	image:WritePixelsBuffer(Vector2.zero,image.Size,pixels)
	textures[kind] = Mesh.freeze(image)
	return textures[kind]
end

-- Light and pigment are sampled both at ground vertices and at the roots
-- of the grass. The web course already contains the baked sun occlusion.
local function smooth(low, high, value)
	local x = clamp((value-low)/(high-low))
	return x*x*(3-2*x)
end

-- Same 96 m texture, rotation and cloud-shadow coordinates as tsl/wind.
function Terrain.stand(x,z)
	local px,pz = (cs*x-sn*z)/96,(sn*x+cs*z)/96
	local i = math.floor(pz%1*512)*512+math.floor(px%1*512)
	return buffer.readu8(stands,i)/255, buffer.readu8(stands,262144+i)/255
end

function Terrain.cloud(x,z,t)
	local u,v = x+1.08*t,z+2.9*t
	local i = math.floor(v/1600%1*512)*512+math.floor((u+v*0.37)/2850%1*512)
	return smooth(0.59,0.79,buffer.readu8(stands,262144+i)/255)
end

local function surface(x,z,wall,facing,ceiling,cloud)
	local shade = math.max(clamp(ceiling*1.4),clamp((x-wall-21+math.noise(z/19,x/12)*14)/8))
	local slope = if x>wall+2 then 1 else smooth(0.17,0.37,facing)
	local dome,tall = Terrain.stand(x,z)
	-- Two scales of cloud-edge light and the meadow's 29 × 47 m swells.
	local big = math.noise(x/29+5.3,z/47+1.9)
	local mid = math.noise(x/14+13.1,z/14+7.7)
	local fine = math.noise(x/5.5+3.7,z/5.5+9.1)
	local v = big*0.46+mid*0.34+fine*0.20
	local broad = smooth(-0.18,0.07,v)
	local crest = smooth(-0.06,0.14,v*0.5+math.noise(x/23+21.7,z/39+8.3)*0.5)
	local light=(0.48+0.63*cloud)*(0.68+0.32*slope)
	local value=light*(0.63+0.18*broad+0.19*crest)+(dome-0.5)*0.14+(tall-0.75)*0.15
	return shade,clamp(value)
end

-- The render grid and source field both have integral metre vertices.
-- Fetch exact lattice points from the row-major buffer without bilinear
-- interpolation. The view outside the western boundary continues its grade.
local function sample(hf,x,z)
	local nx=hf.nx
	local col=math.clamp(x-hf.x0,0,nx-2)
	local r=math.clamp(hf.z0-z,hf.rowLo,hf.rowHi-2)
	local row=r%hf.nz
	local k=(row*nx+col)*4
	local nextK=if row+1==hf.nz then col*4 else k+nx*4
	local h=buffer.readf32(hf.h.data,k)
	local dx=buffer.readf32(hf.h.data,k+4)-h
	local dz=h-buffer.readf32(hf.h.data,nextK)
	return h+math.min(0,x-hf.x0)*0.035,dx,dz,k
end

function Terrain.light(field,x,z,wall)
	local f=field:sample(x,z,normal)
	return surface(x,z,wall,f.nx*0.79+f.ny*0.47+f.nz*0.39,field:ceilingAt(x,z),Terrain.cloud(x,z,0))
end

local function groundColor(field,x,z,wall,dx,dz,offset)
	local facing=(0.47-dx*0.79-dz*0.39)/math.sqrt(dx*dx+1+dz*dz)
	local shade,value=surface(x,z,wall,facing,buffer.readf32(field.ceil.data,offset),Terrain.cloud(x,z,0))
	local map=field.map.data
	local crop = buffer.readu8(map,offset)/255
	local flowers = buffer.readu8(map,offset+1)/255
	local lane = buffer.readu8(map,offset+2)/255
	local stone = buffer.readu8(map,offset+3)/255
	local grain = math.noise(x/2.4,z/2.2,2.8)
	local k=clamp(value+grain*0.19+lane*0.067+flowers*0.16)
	local sun=cool:Lerp(hot,k):Lerp(gold,1-crop):Lerp(warm,stone)
	local unlit=dark:Lerp(teal,k):Lerp(gray,1-crop):Lerp(blue,stone)
	return sun:Lerp(unlit,shade)
end

local function tilePart(self, tx, tz, stride, distant)
	local c, hf, yard = self.course, self.course.hf, self.yard
	local span = if distant then 192 else tile
	local x0, z0 = tx * span, tz * span
	local count = span / stride
	-- Even the coarse rings must keep the vertical step inside the wall.
	-- Otherwise an 8 m triangle covers the rampart and its hanging flags.
	local columns = {}
	local wallMid = c:wallX(z0 + span/2)
	for i = 0, span-1, stride do
		local step = if not yard and not distant and math.abs(x0+i-wallMid) <= 14 then 1 else stride
		for j = 0,stride-1,step do table.insert(columns,x0+i+j) end
	end
	table.insert(columns,x0+span)
	local width = #columns
	local mesh = Mesh.editable()
	local started = os.clock()
	local origin = Vector3.new(x0 + span / 2, hf:heightAt(x0 + span / 2, z0 + span / 2), z0 + span / 2)
	local verts, colors, uv, palette = {}, {}, {}, {}
	local function vertex(x, h, z, color)
		local i = #verts + 1
		verts[i] = mesh:AddVertex(Vector3.new(x, h, z) - origin)
		local key = math.round(color.R*255)*65536+math.round(color.G*255)*256+math.round(color.B*255)
		if not palette[key] then palette[key] = mesh:AddColor(color, 1) end
		colors[i] = palette[key]
		uv[i] = mesh:AddUV(if yard then Vector2.new(x/5,z/5) else Vector2.new((cs*x-sn*z)/96,(sn*x+cs*z)/96))
		return i
	end
	local pigment, coords = table.create(3), table.create(3)
	local function triangle(a, b, d)
		local f = mesh:AddTriangle(verts[a], verts[b], verts[d])
		pigment[1], pigment[2], pigment[3] = colors[a], colors[b], colors[d]
		coords[1], coords[2], coords[3] = uv[a], uv[b], uv[d]
		mesh:SetFaceColors(f, pigment)
		mesh:SetFaceUVs(f, coords)
	end
	for j = 0, count do
		local z = z0 + span - j * stride
		local wall = c:wallX(z)
		local base=if distant then c:wallBase(z) else 0
		if self.streaming and j%3==0 and os.clock()-started>0.0025 then
			task.wait()
			started=os.clock()
			if not self.parent.Parent then mesh:Destroy();return nil end
		end
		for column, x in columns do
			local h,dx,dz,offset = sample(hf,x,z)
			if distant then
				-- The rampart has its own geometry. The coarse valley stops
				-- at the wall so it cannot poke through the near battlements.
				h-=1.25
				if x>wall-9 then
					h=math.min(h,base+0.12-math.max(x-wall,0)*0.037)
				end
			end
			local color
			if yard then
				local slope = clamp((math.abs(dx)+math.abs(dz)-0.11)*2.8)
				local shadow = clamp(0.31*dx+0.22*dz)
				color = Color3.new(1,1,1):Lerp(Color3.fromHex("D4E5FF"),slope):Lerp(Color3.fromHex("80A0CB"),shadow)
			else
				color = groundColor(hf,x,z,wall,dx,dz,offset)
			end
			local v = vertex(x, h, z, color)
			if column > 1 and j > 0 then
				-- Same upper-left to lower-right split as Heightfield.sample.
				triangle(v-width-1, v-width, v)
				triangle(v-width-1, v, v-1)
			end
		end
	end
	-- Skirts hide T junctions between neighbouring detail levels.
	if not yard and not distant then
		for edge = 1, 4 do
			local previous, bottom
			for i = 0,(if edge <= 2 then width-1 else count) do
				local top = ({ 1+i, 1+count*width+i, 1+i*width, (i+1)*width })[edge]
				local point = mesh:GetPosition(verts[top]) + origin
				local v = vertex(point.X, point.Y - 12, point.Z, mesh:GetColor(colors[top]))
				if previous then triangle(previous, top, v); triangle(previous, v, bottom) end
				previous, bottom = top, v
			end
		end
	end
	local part = Mesh.part(mesh, if distant then "Valley" else "Ground", true)
	part.CFrame = CFrame.new(origin)
	part.TextureContent = texture(if yard then "Grid" else "Meadow")
	if distant then
		local model=Instance.new("Model")
		model.Name="Valley"
		model.WorldPivot=CFrame.identity
		part.Parent=model
		Forest.add(c,model,x0,z0,span)
		return model
	end
	return part
end

-- A tile's centre, trees and ground all scale about the eye. This keeps
-- occlusion, parallax and shared tile boundaries intact at low draw distances.
local function compress(tileData,eye)
	local dist=(tileData.center-eye).Magnitude
	local scale=math.min(1,math.floor(22*320/(dist+58)+0.5)/22)
	if scale~=tileData.scale then
		tileData.scale=scale
		tileData.part:ScaleTo(scale)
	end
	tileData.part:PivotTo(CFrame.new(eye*(1-scale)))
end

function Terrain:horizon(eye)
	self.eye=eye
	for _,d in self.tiles do
		if d.center and d.scale~=1 then d.part:PivotTo(CFrame.new(eye*(1-d.scale))) end
	end
end

function Terrain.new(parent, course, yard)
	local self = setmetatable({ course = course, parent = parent, yard = yard, tiles = {}, queue = {} }, Terrain)
	return self
end

function Terrain.preview(parent,course)
	local self = Terrain.new(parent,course,true)
	local start = course.start
	for z=math.floor((start.z-118)/tile),math.floor((start.z+9)/tile) do
		for x=math.floor((start.x-42)/tile),math.floor((start.x+42)/tile) do
			if not parent.Parent then return end
			local distance = math.abs(x*tile+tile/2-start.x)
			tilePart(self,x,z,if distance>tile*0.7 then 8 else 1).Parent = parent
		end
	end
end

function Terrain:plan(point)
	local px,pz = math.floor(point.X/16),math.floor(point.Z/16)
	if px==self.x and pz==self.z then return end
	self.x,self.z = px,pz
	self.eye=point
	local want,pending={},{}
	local function request(x,z,level,distance,distant)
		local key = (if distant then "valley " else "")..x..":"..z
		local old=self.tiles[key]
		local force = old and self.course.kind=="endless" and old.provisional and old.provisional<self.course.hf.rowHi-24
		want[key] = true
		-- Hysteresis on downgrades keeps a wandering front wheel from
		-- alternately remeshing both sides of a patch boundary.
		if not old or force or old.level>level or old.level<level and distance>125 then
			table.insert(pending,{x=x,z=z,level=level,key=key,distance=distance,distant=distant})
		end
	end
	local tx,tz=math.floor(point.X/tile),math.floor(point.Z/tile)
	local radius=if self.yard then 2 else 3
	for j=-radius,radius do
		for i=-radius,radius do
			local x,z=tx+i,tz+j
			local distance=math.max(math.abs(x*tile+32-point.X),math.abs(z*tile+32-point.Z))
			local level=if distance<84 then 1 elseif distance<143 then 2 else 4
			if self.yard then
				if x < -4 or x>2 then continue end
				level=if distance<90 or (self.course.hf.nx<600 and x>=-2 and x<=0) then 1 else 2
			end
			request(x,z,level,distance,false)
		end
	end
	if not self.yard then
		local x0,z0=math.floor(point.X/192),math.floor(point.Z/192)
		for x=x0-3, math.min(0,x0+3) do
			for z=z0-5,z0+3 do
				local dx,dz=x*192+96-point.X,z*192+96-point.Z
				local distance=math.sqrt(dx*dx+dz*dz)
				if distance>955 then continue end
				request(x,z,8,240+distance,true)
			end
		end
	end
	for key,old in self.tiles do
		if not want[key] then old.part:Destroy();self.tiles[key]=nil
		elseif old.center then compress(old,point) end
	end
	table.sort(pending,function(a,b) return a.distance<b.distance end)
	self.queue,self.want=pending,want
end

function Terrain:fill(streaming)
	if self.busy then return end
	self.busy,self.streaming=true,streaming
	while #self.queue>0 and self.parent.Parent do
		local job=table.remove(self.queue,1)
		local field=self.course.hf
		local row=field.z0-job.z*(if job.distant then 192 else tile)
		local provisional=if row>=field.rowHi-24 then row else nil
		local part=tilePart(self,job.x,job.z,job.level,job.distant)
		if not part then break end
		if not self.parent.Parent or not self.want[job.key] then part:Destroy();continue end
		local old=self.tiles[job.key]
		local item={part=part,level=job.level,provisional=provisional}
		if job.distant then
			item.center=part.Valley.Position
			compress(item,self.eye)
		end
		part.Parent=self.parent
		if old then old.part:Destroy() end
		self.tiles[job.key]=item
	end
	self.busy,self.streaming=false,false
end

function Terrain:update(point)
	self:plan(point)
	if not self.busy and #self.queue>0 then task.defer(self.fill,self,true) end
end

return Terrain
