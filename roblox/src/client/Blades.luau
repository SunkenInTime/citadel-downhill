-- The grass uses a reusable skinned square of geometry. Roots interpolate
-- between three bones on the same diagonal as the terrain triangles. Moving
-- those bones bends the canopy without uploading vertices for each blade.
local Mesh = require(script.Parent.Mesh)
local Blades = {}
local palette = require(game:GetService("ReplicatedStorage").Engine.config.look).MEADOW
local up = Vector3.yAxis
local tau = 2 * math.pi
local cache = {}

local function lattice(size, cells)
	local mesh, grid = Mesh.editable(), {}
	local step = size / cells
	for j = 0, cells do
		for i = 0, cells do
			local origin = Vector3.new(step * i - size / 2, 0, step * j - size / 2)
			local name = "Root" .. #grid
			local frame = CFrame.new(origin)
			local id = mesh:AddBone({ Name = name, CFrame = frame, Virtual = false })
			table.insert(grid, { id = id, name = name, frame = frame })
		end
	end
	local bones, weights = table.create(3), table.create(3)
	local function root(x, z)
		local u, v = (x + size / 2) / step, (z + size / 2) / step
		local i, j = math.clamp(math.floor(u), 0, cells - 1), math.clamp(math.floor(v), 0, cells - 1)
		local a = j * (cells + 1) + i + 1
		u, v = math.clamp(u - i, 0, 1), math.clamp(v - j, 0, 1)
		bones[1], bones[2] = grid[a + 1].id, grid[a + cells + 1].id
		if u + v <= 1 then
			bones[3] = grid[a].id
			weights[1], weights[2], weights[3] = u, v, 1 - (u + v)
		else
			bones[3] = grid[a + cells + 2].id
			weights[1], weights[2], weights[3] = 1 - v, 1 - u, u + v - 1
		end
	end
	local function point(p)
		local id = mesh:AddVertex(p)
		mesh:SetVertexBones(id, bones)
		mesh:SetVertexBoneWeights(id, weights)
		return id
	end
	local colors = table.create(3)
	local function tri(a, b, c, ca, cb, cc)
		colors[1], colors[2], colors[3] = ca, cb, cc
		mesh:SetFaceColors(mesh:AddTriangle(a, b, c), colors)
	end
	return mesh, grid, root, point, tri
end

local function grow(kind, variant)
	local near = kind == "near"
	local flower = kind == "flower" or kind == "buttercup"
	-- Fix the cost at 25 bones per patch. Far patches span four times
	-- the width of near ones and keep the same world-space tuft density.
	local size = if near then 4 elseif kind == "far" then 16 else 8
	local m, grid, root, point, tri = lattice(size,4)
	local random = Random.new(440 + variant * 718 + string.byte(kind))
	local function rand(a, b) return random:NextNumber(a, b) end
	local function pigment(hex) return m:AddColor(Color3.fromHex(hex), 1) end
	local function shade(hex)
		return m:AddColor(Color3.fromRGB(bit32.rshift(hex,16),bit32.extract(hex,8,8),bit32.band(hex,255)),1)
	end
	local ivory, amber, honey = shade(palette.daisy), shade(palette.daisyCenter), shade(palette.buttercup)
	local violet, lilac = shade(palette.gentian), shade(palette.lupine)
	local columns = {
		{ shade(palette.depth[1]), pigment("205C3D"), shade(palette.tip[1]) },
		{ shade(palette.depth[1]), pigment("3A7034"), pigment("639735") },
		{ shade(palette.depth[2]), pigment("508639"), shade(palette.tip[2]) },
		{ shade(palette.depth[2]), pigment("779B31"), pigment("A7C343") },
		{ pigment("385922"), pigment("92B137"), shade(palette.tip[3]) },
	}
	local function between(range) return rand(range[1],range[2]) end
	local function blossom(p, dir, height, tint, seed, radius)
		local stalk = p + (up + dir*0.24)*height
		local center = point(stalk)
		local axis = Vector3.xAxis*0.0038
		tri(point(p - axis),point(p + axis),center,columns[1][1],columns[3][2],columns[5][2])
		-- Five lobes and a separate golden disc. A real lip on the rim
		-- keeps upturned flowers visible even when skimming the grass.
		local tilt = CFrame.Angles(rand(0.39,0.95),0,rand(-0.55,0.55))*CFrame.Angles(0,rand(0,tau),0)
		local inner, outer = {}, {}
		for j = 1,15 do
			local angle = j*tau/15
			local u = tilt:VectorToWorldSpace(Vector3.new(math.cos(angle),0,math.sin(angle)))
			local r = if j%3==0 then 0.65 else 1
			outer[j] = point(stalk + (u*r + tilt.UpVector*(0.17*r))*radius)
			inner[j] = point(stalk + (u*0.265 + tilt.UpVector*0.045)*radius)
		end
		for j = 1,15 do
			local nextIndex = j%15+1
			tri(center,inner[j],inner[nextIndex],seed,seed,seed)
			tri(inner[j],outer[j],outer[nextIndex],tint,tint,tint)
			tri(inner[j],outer[nextIndex],inner[nextIndex],tint,tint,tint)
		end
	end
	if flower then
		local half, cupSeed = size/2,pigment("E49522")
		for _ = 1,24 do
			local x,z = rand(-half,half),rand(-half,half)
			local roll = rand(0,1)
			local cup = kind=="buttercup" or roll < palette.buttercupShare*0.43
			local purple = not cup and roll > 0.866
			local seed = if cup then cupSeed elseif purple then ivory else amber
			local stalk = rand(0.25,0.346)
			for _ = 1,random:NextInteger(3,8) do
				local a,r = rand(0,tau),rand(0.015,0.51)
				local u,v = (x+math.cos(a)*r+half)%size-half,(z+math.sin(a)*r+half)%size-half
				root(u,v)
				local tint = if cup then honey elseif purple then (if rand(0,1)>0.5 then violet else lilac) else ivory
				local height = between(palette.flowerStand)*stalk
				local radius = palette.flowerNearSize * between(palette.flowerR) * (if cup then 0.91 elseif purple then 0.93 else 0.98)
				blossom(Vector3.new(u,0,v),Vector3.new(math.sin(a),0,math.cos(a)),height,tint,seed,radius)
			end
		end
	else
		local far = kind == "far"
		local count = if near then 2170 elseif far then 2000 else 2460
		local n = if far then 2 else 3
		for _ = 1, count do
			local x,z = rand(-size/2,size/2),rand(-size/2,size/2)
			root(x,z)
			local patch = math.noise(x/palette.mottleScale,z/palette.mottleScale,1.28)
			local crown = math.noise(x/palette.leanGroup,z/palette.leanGroup,variant+0.24)
			local bend = math.noise(x*0.78,z*0.78,variant+1.42)
			local lean = math.clamp(0.4 + bend*0.67, palette.leanRange[1],palette.leanRange[2])
			local span = between(palette.fanOpen)
			local skew = rand(-0.5,0.5)*palette.fanSkew*n
			local height = between(palette.bladeH)*(1 + crown*0.54 + patch*0.34)
			local tone = 3.08 + patch*3.53 + crown*2.46 + bend*1.26 + rand(-0.42,0.42)
			local az = rand(0,tau)
			local gust = Vector3.new(-0.29+0.55*crown,0,0.05 + bend*0.58)
			local half = if near then between(palette.bladeW)*1.19 elseif far then rand(0.04,0.092) else rand(0.018,0.037)
			for leaf = 0,n-1 do
				local b1,b2,b3 = rand(0,1),rand(0,1),rand(0,1)
				local splay = (leaf-(n-1)*0.5+skew)*3.4/n*span+(b3-0.5)*1.3
				local angle = az+splay
				local dir = Vector3.new(math.cos(angle),0,math.sin(angle))
				local amount = palette.fanBend[1]+(palette.fanBend[2]-palette.fanBend[1])*b1^1.6
				local push = dir*lean*amount + gust
				local bm = math.min(1.5,push.Magnitude)
				local bd = if bm > 0.0001 then push.Unit else dir
				local p = Vector3.new(x,0,z)+Vector3.new(math.cos(tau*b1),0,math.sin(tau*b1))*(b2*palette.tuftRoot)
				local h = if leaf==0 then height else height*between(palette.fanH)
				local w = if leaf==0 then half else half*(0.72+0.28*b3)
				local axis = Vector3.new(-bd.Z,0,bd.X) + Vector3.xAxis*(if bd.Z>0 then -1.2 else 1.2)
				local width = axis.Unit*w
				local floor = p - up*(if near then 0.026 else 0.042)
				local a, b = point(floor-width*0.85),point(floor+width*0.85)
				-- Same cubic spine as the web shader, sampled at t=0, 0.5, 1.
				local endPoint = (bd*math.sin(bm)+up*math.cos(bm))*(1-bm*0.1)
				local tip = point(p+endPoint*h)
				local column = columns[math.clamp(math.round(tone+bd.X*0.42+(b1-0.5)*0.64),1,5)]
				local dark, mid, light = column[1],column[2],column[3]
				if near then
					local control = endPoint-(bd*math.sin(bm*1.2)+up*math.cos(bm*1.2))*0.34
					local knee = p+(up*0.135+control*0.375+endPoint*0.125)*h
					local w1 = width*(0.5^between(palette.fanTip)*1.1)
					local c,d = point(knee-w1),point(knee+w1)
					tri(a,b,c,dark,dark,mid)
					tri(b,d,c,dark,mid,mid)
					tri(c,d,tip,mid,mid,light)
				else
					tri(a,b,tip,mid,if far then mid else dark,light)
				end
			end
		end
	end
	local part = Mesh.part(m, kind, true)
	for _, item in grid do
		local bone = Instance.new("Bone")
		bone.Name, bone.CFrame, bone.Parent = item.name, item.frame, part
	end
	return part
end

function Blades.template(kind, variant)
	local key = kind .. variant
	if not cache[key] then cache[key] = grow(kind, variant) end
	return cache[key]
end
return Blades
