-- Solve the web cloth in a frame that follows the bike. The solver keeps
-- world axes and air speed, even if a long frame skips some simulation time.
local Assets = game:GetService("AssetService")
local E = game:GetService("ReplicatedStorage").Engine
local wind = require(E.config.tuning).CAPE_SIM
local tickLength = 1/120
local Cloth = require(E.sim.cape.ClothSim).ClothSim
local new = require(E.lualib_bundle).__TS__New
local Mesh = require(script.Parent.Mesh)
local Cape = {}
Cape.__index = Cape

local embroidery
local function fabric()
	if embroidery then return embroidery end
	local n = 384
	local image = assert(Assets:CreateEditableImage({Size = Vector2.new(n,n)}))
	local pixels = buffer.create(n*n*4)
	for i = 0, n - 1 do
		local v = (i + 0.5) / n
		local width = 0.28 + 0.62 * v^0.75
		local y = math.abs((v - 0.61) * 1.08)
		for j = 0, n - 1 do
			local x = math.abs((j + 0.5) / n - 0.5) * width
			local r = math.sqrt(x*x+y*y)
			local point = math.min(x + 0.215*y, y + 0.31*x)
			local edge = math.min(width*0.5-x, (1-v)*1.08)
			local gold = (point < 0.061 and r > 0.024) or math.abs(r - 0.155) < 0.007
				or math.abs(edge - 0.035) < 0.011 or math.abs(edge - 0.06) < 0.0035
			local k = (i * n + j) * 4
			local cord = if (i+j)%4<2 then 3 else -2
			local warm = math.floor(7 * v + math.noise(j*0.25,i*0.25) * 5 + cord)
			buffer.writeu32(pixels, k, if gold then 0xff96e5ff else 0xff2630ee + warm * 257)
		end
	end
	image:WritePixelsBuffer(Vector2.zero, image.Size, pixels)
	embroidery = Mesh.freeze(image)
	return embroidery
end

local function panel(m, verts, uv, colors, a, b, c)
	local face = m:AddTriangle(verts[a], verts[b], verts[c])
	m:SetFaceUVs(face, {uv[a],uv[b],uv[c]})
	m:SetFaceColors(face, {colors[a],colors[b],colors[c]})
end

local function xyz(v)
	return {v.X, v.Y, v.Z}
end

local function capsule(list, k, a, b, r)
	list[k], list[k+1], list[k+2] = a.X, a.Y, a.Z
	list[k+3], list[k+4], list[k+5], list[k+6] = b.X, b.Y, b.Z, r
end

local heights = {}
local function dorsalFields()
	local fields = {}
	for i, field in Mesh.backs do
		local f = table.clone(field)
		if not heights[i] then heights[i] = require(E.Compat).dense(field.z) end
		f.z = heights[i]
		fields[i] = f
	end
	return fields
end

function Cape.new(parent, simple, color)
	local cloth = if simple then nil else new(Cloth)
	local cols, rows = if cloth then cloth.cols else 7, if cloth then cloth.rows else 10
	local m = Mesh.editable()
	local verts, uv, colors = {}, {}, {}
	for j = 0, rows-1 do
		local v = j / (rows-1)
		for i = 0, cols-1 do
			local u = i / (cols-1)
			local k = j*cols+i+1
			verts[k] = m:AddVertex(Vector3.new((u-0.5)*0.94, -v, v))
			uv[k] = m:AddUV(Vector2.new(u,v))
			colors[k] = m:AddColor(Color3.new(1,1,1), 1)
			if i > 0 and j > 0 then
				panel(m,verts,uv,colors,k-cols-1,k-1,k)
				panel(m,verts,uv,colors,k-cols-1,k,k-cols)
			end
		end
	end
	local part, packed = Mesh.animated(m, "Damask")
	part.TextureContent = fabric()
	if color then part.Color = color end
	part.Parent = parent
	return setmetatable({
		mesh = packed, part = part, cloth = cloth, verts = verts, colors = colors,
		cols = cols, rows = rows, points = table.create(cols*rows), timer = 0,
		drive = {
			wind = {0, 0, 0}, frameVel = {0,0,0},
			torsoR = 0.16, backs = if simple then {} else dorsalFields(), capsules = {}, capsuleCount = 4,
			ellipsoids = {}, ellipsoidCount = 1, updraft = 0, still = 0,
			chargeLeft = 1, glide = 0, time = 0,
		},
	}, Cape)
end

local sun = Vector3.new(-0.57, 0.74, 0.35)
local function outside(f, cf, anchor)
	local p = cf:PointToObjectSpace(anchor)
	local x, y = (p.X-f.x0)/f.cell, (p.Y-f.y0)/f.cell
	if x < -1 or x > f.nx or y < -1 or y > f.ny then return anchor end
	local i = math.clamp(math.round(y),0,f.ny-1)*f.nx + math.clamp(math.round(x),0,f.nx-1)
	return anchor + cf.ZVector * math.max(0, f.z[i]+wind.skin*0.5-p.Z)
end

local offsets = {}
for name, node in Mesh.nodes do offsets[name] = Vector3.new(unpack(node.offset)) end

function Cape:update(s, root, rig, dt, reset)
	local world = Vector3.new(s.x,s.y,s.z)
	root -= world
	local body = root*rig.Torso
	local spacer = Vector3.new(0,wind.collarUp,wind.collarBack)
	local al, ac, ar = body*(offsets.CapeAnchorLeft+spacer), body*(offsets.CapeAnchorCenter+spacer), body*(offsets.CapeAnchorRight+spacer)
	local d = self.drive
	for _, f in d.backs do
		local cf = root*rig[f.name]
		f.o, f.ax, f.ay, f.az = xyz(cf.Position), xyz(cf.XVector), xyz(cf.YVector), xyz(cf.ZVector)
		al, ac, ar = outside(f,cf,al), outside(f,cf,ac), outside(f,cf,ar)
	end
	self.part.CFrame = CFrame.new(ac+world)
	local elapsed = math.min(dt, 0.05)
	if reset then self.timer, d.time = 0, 0 end
	self.timer = math.min(self.timer+elapsed,2*tickLength)
	d.time += elapsed
	if not reset and self.timer < tickLength then return end
	local right, up, back = root.RightVector, root.UpVector, -root.LookVector
	local cloth = self.cloth
	local cols, rows, points = self.cols, self.rows, self.points
	if cloth then
		d.al, d.ac, d.ar = xyz(al), xyz(ac), xyz(ar)
		local sh,ch = math.sin(s.heading),math.cos(s.heading)
		d.right,d.up,d.back = {ch,0,-sh},{0,1,0},{sh,0,ch}
		local gust = (1+0.22*math.sin(d.time*0.7)+0.12*math.sin(d.time*1.9+1.3))*(if d.still>0 then wind.breezeStill else 1)
		for j = 1,3 do d.wind[j] = (wind.breeze[j]+wind.breezePerSpeed[j]*s.speed)*gust end
		d.vel = {s.vx,s.vy,s.vz}
		d.frameVel = d.vel
		d.torsoA = xyz(root * rig.Pelvis * offsets.Pelvis)
		d.torsoB = xyz(root*rig.Head*offsets.Head)
		d.groundY, d.speed, d.tuck, d.grind = (self.surface or s.y)-s.y, s.speed, s.tuck, s.grind
		local head = root*rig.Head*(offsets.Head+Vector3.new(0,0.135,-0.026))
		capsule(d.capsules,0,head,head,0.15)
		capsule(d.capsules,7,body*offsets.UpperArmL,root*rig.ForearmL*offsets.ForearmL,0.055)
		capsule(d.capsules,14,body*offsets.UpperArmR,root*rig.ForearmR*offsets.ForearmR,0.055)
		local bike = root*rig.FrameGroup
		capsule(d.capsules,21,bike*Vector3.new(0,0.95,0.2),bike*Vector3.new(0,0.95,0.54),0.075)
		local hub = root*rig.RearWheel*offsets.RearWheel
		local e = d.ellipsoids
		e[0], e[1], e[2] = hub.X,hub.Y,hub.Z
		e[3], e[4], e[5] = bike.XVector.X,bike.XVector.Y,bike.XVector.Z
		e[6], e[7], e[8] = bike.YVector.X,bike.YVector.Y,bike.YVector.Z
		e[9], e[10], e[11] = bike.ZVector.X,bike.ZVector.Y,bike.ZVector.Z
		e[12], e[13], e[14] = 0.07,0.37,0.37
		if reset then cloth:reset(d) end
		while self.timer>=tickLength do
			cloth:step(d,tickLength)
			self.timer -= tickLength
		end
		-- Measure from the actual pinned collar of the last fixed step.
		-- The current pose may have travelled another half wheel by now.
		local anchor = cloth.anchorPrev
		local origin = Vector3.new(anchor[3],anchor[4],anchor[5])
		local pos = cloth.pos
		for i = 1, #self.verts do
			local k = (i-1)*3
			points[i] = Vector3.new(pos[k],pos[k+1],pos[k+2])-origin
		end
	else
		self.timer = 0
		-- Remote riders' cloth follows their interpolated bike and speed
		-- without running an additional constraint solver per spectator.
		local stretch = math.clamp(s.speed/18,0,1)
		for j = 0, rows-1 do
			local v = j/(rows-1)
			local sway = 0.095 * math.sin(d.time*7 - v*5) * v
			local wave = 0.07 * math.sin(d.time*11 - v*8) * v
			for i = 0, cols-1 do
				local x = (i/(cols-1)-0.5) * (0.26 + 0.59*v^0.75)
				points[j*cols+i+1] = body.RightVector*(x+sway-0.14*v) + back*(v*(0.6+0.42*stretch))
					+ up*(v*(-0.74+0.43*stretch) + wave + 0.024*math.sin(17*x))
			end
		end
	end
	-- The physical constraints have skin clearance. Sew the visible top
	-- edge directly to the jersey, including when the rider folds forward.
	for i = 1,cols do
		local x = (2*(i-1)/(cols-1)-1)*0.129
		local stitch = body*(offsets.CapeAnchorCenter+Vector3.new(x, 0, 0.006))-ac
		local delta = stitch-points[i]
		points[i] = stitch
		points[i+cols] += delta*0.48
	end
	local m = self.mesh
	for i, id in self.verts do
		m:SetPosition(id,points[i])
		local u = (i-1)%cols
		local a = points[if u < cols-1 then i+1 else i] - points[if u > 0 then i-1 else i]
		local b = points[if i <= cols*(rows-1) then i+cols else i] - points[if i > cols then i-cols else i]
		local n = b:Cross(a)
		local intensity = 0.73 + 0.27*math.abs(n:Dot(sun))/math.max(n.Magnitude,0.0001)
		m:SetColor(self.colors[i], Color3.new(intensity,intensity^1.7,intensity^1.4))
	end
end

function Cape:destroy()
	self.part:Destroy()
	self.mesh:Destroy()
end

return Cape
