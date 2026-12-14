-- The grass uses a reusable skinned square of geometry. Roots interpolate
-- between three bones on the same diagonal as the terrain triangles. Moving
-- those bones bends the canopy without uploading vertices for each blade.
local Units = require(script.Parent.Units)
local Mesh = require(script.Parent.Mesh)
local Blades = { outer = 56 }
local palette = require(game:GetService("ReplicatedStorage").Engine.config.look).MEADOW
local up = Vector3.yAxis
local tau = 2 * math.pi
local cache = {}

local Exposure = require(script.Parent.Exposure)
local Canopy = require(script.Parent.Canopy)

local function lattice(size, cells, moving, detail)
	local mesh, grid, swept = Mesh.editable(), {}, {}
	local step = size / cells
	for j = 0, cells do
		for i = 0, cells do
			local origin = Vector3.new(step * i - size / 2, 0, step * j - size / 2)
			local name = "Root" .. #grid
			local frame = CFrame.new(origin)
			local id = mesh:AddBone({ Name = name, CFrame = frame, Virtual = false })
			table.insert(grid, { id = id, name = name, frame = frame })
			if moving then
				local tailName = "Sweep" .. name
				local tail = mesh:AddBone({ Name = tailName, CFrame = frame, Virtual = false })
				swept[id] = { id = tail, name = tailName, frame = frame }
			end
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
	local mixed, ratio = table.create(4), table.create(4)
	local function point(p, exposure)
		local id = mesh:AddVertex(p)
		if not moving or not exposure or exposure == 0 then
			mesh:SetVertexBones(id, bones)
			mesh:SetVertexBoneWeights(id, weights)
		else
			-- Walk the barycentric weights just once. Split the one that
			-- spans this point's phase within the shutter, keeping four
			-- or fewer influences and the same surface interpolation.
			local phase = if exposure == true then 1 else exposure
			local n = 0
			for j = 1, 3 do
				local w, index = weights[j], bones[j]
				local a = math.min(phase, w)
				if a > 0 then
					n += 1
					mixed[n], ratio[n] = swept[index].id, a
					phase -= a
				end
				if w > a then
					n += 1
					mixed[n], ratio[n] = index, w - a
				end
			end
			for j = n + 1, 4 do
				mixed[j], ratio[j] = nil, nil
			end
			mesh:SetVertexBones(id, mixed)
			mesh:SetVertexBoneWeights(id, ratio)
		end
		return id
	end
	local colors = table.create(3)
	-- Each fan catches light in its own direction. Let the wind rotate
	-- these bent normals together with the stem. Quantizing the azimuth
	-- keeps the normal pool small even on the largest field meshes.
	local n = mesh:AddNormal(up)
	local crown = table.create(24)
	for i = 1, 24 do
		local a = tau * i / 24
		crown[i] = mesh:AddNormal(Vector3.new(0.42 * math.cos(a), 1, 0.42 * math.sin(a)).Unit)
	end
	local normals = { n, n, n }
	local function aim(angle)
		local id = crown[math.floor(angle * (24 / tau)) % 24 + 1]
		normals[1], normals[2], normals[3] = id, id, id
	end
	local samples = {}
	local function tri(a, b, c, ca, cb, cc, uv)
		colors[1], colors[2], colors[3] = ca, cb, cc
		local f = mesh:AddTriangle(a, b, c)
		if samples[ca] then
			local lo, hi = samples[ca], samples[cb]
			-- The middle triangle of the near blade spans the two right
			-- vertices and the left knee. All other faces point upward.
			if uv == "knee" then
				colors[1], colors[2], colors[3] = lo[1], hi[1], samples[cc][-1]
			else
				colors[1], colors[2], colors[3] = lo[-1], hi[1], samples[cc][if uv == "base" then -1 else 0]
			end
			mesh:SetFaceUVs(f, colors)
		else
			mesh:SetFaceColors(f, colors)
		end
		mesh:SetFaceNormals(f, normals)
		if type(uv) == "table" then
			mesh:SetFaceUVs(f, uv)
		end
		return f
	end
	return mesh, grid, root, point, tri, swept, samples, aim
end

local function grow(kind, variant)
	local detail = kind == "furrow"
	local near = kind == "near" or detail
	local flower = kind == "flower" or kind == "buttercup"
	-- Distant strokes share a larger lattice. Sampling it every five metres
	-- keeps the strokes grounded on ridges without drawing another near field.
	local distant = kind == "strokes"
	local size = if near then 4 elseif distant then Blades.outer elseif kind == "far" then 16 else 8
	local cells = if distant then 11 elseif detail or kind == "far" then 8 else 4
	local m, grid, root, point, tri, swept, samples, aim =
		lattice(size, cells, (near and not detail) or flower or kind == "middle", detail)
	local random = Random.new(440 + variant * 718 + string.byte(kind))
	local function rand(a, b) return random:NextNumber(a, b) end
	local function pigment(hex) return m:AddColor(Color3.fromHex(hex), 1) end
	local function shade(hex)
		return m:AddColor(Color3.fromRGB(bit32.rshift(hex, 16), bit32.extract(hex, 8, 8), bit32.band(hex, 255)), 1)
	end
	local ivory, amber, honey = shade(palette.daisy), shade(palette.daisyCenter), shade(palette.buttercup)
	local violet, lilac = shade(palette.gentian), shade(palette.lupine)
	local columns = {
		{ shade(palette.depth[1]), pigment("205C3D"), shade(palette.tip[1]) },
		{ shade(palette.depth[1]), pigment("427136"), pigment("639735") },
		{ shade(palette.depth[2]), pigment("5D8634"), shade(palette.tip[2]) },
		{ shade(palette.depth[2]), pigment("809E35"), pigment("A7C343") },
		{ pigment("385922"), pigment("92B137"), shade(palette.tip[3]) },
	}
	local cupSeed = pigment("E49522")
	local skin, atlas
	if (near and not detail) or kind == "middle" then
		skin = Exposure.blades(m, columns, samples)
	elseif flower then
		skin, atlas = Exposure.flowers(m, { { ivory, amber }, { violet, ivory }, { lilac, ivory }, { honey, cupSeed } })
	end
	local function between(range) return rand(range[1], range[2]) end
	local canopy, leafUV, headUV
	if distant or kind == "far" then
		canopy = Canopy.texture()
		if canopy then
			leafUV, headUV = Canopy.add(m, size, cells, distant, root, point, tri)
		end
	end
	local softRim = {}
	local function rim(id)
		if not softRim[id] then
			-- Let the colours of the sward show through the swept petals.
			local c = m:GetColor(id):Lerp(Color3.fromHex("BDC57B"), 0.25)
			softRim[id] = m:AddColor(c, 0.52)
		end
		return softRim[id]
	end
	local function blossom(p, dir, height, tint, seed, radius)
		local uv = if atlas then atlas[tint] else nil
		local petal = uv and uv.petal
		local stalk = p + (up + dir * 0.24) * (height + 0.032)
		local center = point(stalk, 0.5)
		local axis = Vector3.xAxis * 0.0038
		tri(
			point(p - axis, 0.5),
			point(p + axis, 0.5),
			center,
			columns[1][1],
			columns[3][2],
			columns[5][2],
			uv and uv.stem
		)
		-- Five lobes and a separate golden disc. A real lip on the rim
		-- keeps upturned flowers visible even when skimming the grass.
		aim(math.atan2(dir.Z, dir.X) * 0.28 + 0.33)
		-- Use the shader's crown slope and spread. Towards +Z is
		-- towards the rider on the descent. Give each head its own
		-- bearing so a turn never reveals a sheet of parallel discs.
		local tip = palette.flowerTiltMin
			+ (palette.flowerTilt - palette.flowerTiltMin) * rand(0, 1) ^ palette.flowerTiltSkew
		local az = rand(0, tau)
		local aimX, aimZ = math.cos(az) * palette.flowerTiltSpread, 1 + math.sin(az) * palette.flowerTiltSpread
		local tilt = CFrame.fromOrientation(math.atan2(tip, 1 - tip), math.atan2(aimX, aimZ), 0)
			* CFrame.Angles(0, rand(0, tau), 0)
		local inner, outer, edge = {}, {}, {}
		for j = 1, 15 do
			local angle = j * tau / 15
			local u = tilt:VectorToWorldSpace(Vector3.new(math.cos(angle), 0, math.sin(angle)))
			local r = if j % 3 == 0 then 0.65 else 1
			local sweptEdge = 0.5 + 0.094 * r * u.Z
			outer[j] = point(stalk + (u * r + tilt.UpVector * (0.17 * r)) * radius, sweptEdge)
			edge[j] = rim(tint)
			inner[j] = point(stalk + (u * 0.265 + tilt.UpVector * 0.045) * radius, 0.5 + 0.016 * u.Z)
		end
		for j = 1, 15 do
			local nextIndex = j % 15 + 1
			tri(center, inner[nextIndex], inner[j], seed, seed, seed, uv and uv.seed)
			tri(inner[j], outer[nextIndex], outer[j], tint, edge[nextIndex], edge[j], petal)
			tri(inner[j], inner[nextIndex], outer[nextIndex], tint, tint, edge[nextIndex], petal)
		end
		-- Three planes give the moving flower a soft edge even in a side view.
		if uv then
			local half = radius * 1.34
			local slope = Vector3.new(0, 0.05, -0.8) * half
			for arc = 0, 2 do
				local axis = Vector3.new(math.cos(arc * math.pi / 3), math.sin(arc * math.pi / 3), 0) * half
				local a = point(stalk + slope - axis)
				local b = point(stalk - slope - axis, true)
				local c = point(stalk + slope + axis)
				local d = point(stalk - slope + axis, true)
				tri(a, b, c, tint, tint, tint, uv.start)
				tri(b, d, c, tint, tint, tint, uv.finish)
			end
		end
	end
	local function fleck(p, side, stem, tint, center)
		local a, b = point(p - side - stem), point(p + side - stem)
		local c, d = point(p - side + stem), point(p + side + stem)
		tri(a, b, c, tint, center, tint, headUV and headUV[1])
		tri(c, b, d, tint, center, tint, headUV and headUV[2])
	end
	if distant then
		-- A group of tapered marks stands in for the much finer shell fibres
		-- that are less than a pixel across at this distance. Keep the light
		-- and dark sides together as the camera skims over a crest.
		local leaf, glow, shadeTip = pigment("ABC84E"), pigment("DEE987"), pigment("86AB43")
		local cream = shade(palette.farBloom)
		local half = size / 2
		for _ = 1, 4170 do
			local x, z = rand(-half, half), rand(-half, half)
			local knot = math.noise(x * 0.53, z * 0.41, 3.3)
			local bank = math.noise(x * 0.16, z * 0.23, 0.1) + knot * 0.62
			local total = if bank < -0.38 then 2 else 4
			local head = bank > 0.18 and rand(0, 1) < 0.22
			local tint = if bank < -0.14 then shadeTip elseif bank < 0.24 then leaf else glow
			local tone = if bank < -0.14 then shadeTip else columns[4][2]
			for j = 1, total do
				local u, v = (x + half + rand(-0.72, 0.72)) % size - half, (z + half + rand(-0.39, 0.39)) % size - half
				root(u, v)
				local pos = Vector3.new(u, 0, v)
				local a, w = rand(-1, 1), rand(0.085, 0.286)
				aim(3 * a)
				local left = Vector3.new(w * math.cos(a), 0, w * math.sin(a))
				local stem = Vector3.new(-0.11 + knot * 0.42, rand(0.23, 0.384) + bank * 0.096, 0.05)
				if head and j == 1 then
					local t = pos + stem + up * 0.047
					fleck(t, left, up * 0.106, cream, ivory)
				else
					local foot = pos - up * 0.07
					tri(point(foot - left), point(foot + left), point(pos + stem), tone, leaf, tint, leafUV)
				end
			end
		end
	elseif flower then
		local half = size / 2
		-- Keep each group tight. More individual sites cover the same
		-- surface with gaps between them, following Meadow.flowerCluster.
		for _ = 1, 81 do
			local x, z = rand(-half, half), rand(-half, half)
			local roll = rand(0, 1)
			local cup = kind == "buttercup" or roll < palette.buttercupShare * 0.68
			local purple = not cup and roll > (if variant == 2 then 0.45 else 0.89)
			local seed = if cup then cupSeed elseif purple then ivory else amber
			local stalk = palette.bladeH[2] * rand(0.68, 1.0)
			for _ = 1, random:NextInteger(2, 4) do
				local a, r = rand(0, tau), between(palette.clusterR)
				r *= math.sqrt(rand(0, 1)) * 0.75 + rand(0, 1) ^ 5 * 1.6
				local u, v = (x + math.cos(a) * r + half) % size - half, (z + math.sin(a) * r + half) % size - half
				root(u, v)
				local tint = if cup then honey elseif purple then (if rand(0, 1) > 0.5 then violet else lilac) else ivory
				local stand = palette.flowerStand
				local height = (stand[1] + (stand[2] - stand[1]) * rand(0, 1) ^ palette.flowerStandSkew) * stalk
				local radius = palette.flowerNearSize
					* between(palette.flowerR)
					* (if cup then 0.91 elseif purple then 1.03 else 1.13)
				blossom(Vector3.new(u, 0, v), Vector3.new(math.sin(a), 0, math.cos(a)), height, tint, seed, radius)
			end
		end
	else
		local far = kind == "far"
		local count = if detail then 1820 elseif near then 2170 elseif far then 3050 else 2460
		local n = if far then 2 else 3
		for _ = 1, count do
			local x, z = rand(-size / 2, size / 2), rand(-size / 2, size / 2)
			root(x, z)
			local patch = math.noise(x / palette.mottleScale, z / palette.mottleScale, 1.28)
			local crown = math.noise(x / palette.leanGroup, z / palette.leanGroup, variant + 0.24)
			local bend = math.noise(x * 0.78, z * 0.78, variant + 1.42)
			local lean = math.clamp(0.4 + bend * 0.67, palette.leanRange[1], palette.leanRange[2])
			local span = between(palette.fanOpen)
			local skew = rand(-0.5, 0.5) * palette.fanSkew * n
			local height = between(palette.bladeH) * (1 + crown * 0.54 + patch * 0.34)
			local tone = (if detail then 3.23 else 3.08) + patch * 3.53 + crown * 2.46 + bend * 1.26 + rand(-0.42, 0.42)
			local az = rand(0, tau)
			local gust = Vector3.new(-0.29 + 0.55 * crown, 0, 0.05 + bend * 0.58)
			local half = if near
				then between(palette.bladeW) * (if detail then 1.07 else 1.19)
				elseif far then rand(0.04, 0.092)
				else rand(0.018, 0.037)
			for leaf = 0, n - 1 do
				local b1, b2, b3 = rand(0, 1), rand(0, 1), rand(0, 1)
				local splay = (leaf - (n - 1) * 0.5 + skew) * 3.4 / n * span + (b3 - 0.5) * 1.3
				local angle = az + splay
				aim(angle)
				local dir = Vector3.new(math.cos(angle), 0, math.sin(angle))
				local amount = palette.fanBend[1] + (palette.fanBend[2] - palette.fanBend[1]) * b1 ^ 1.6
				local push = dir * lean * amount + gust
				local bm = math.min(1.5, push.Magnitude)
				local bd = if bm > 0.0001 then push.Unit else dir
				local p = Vector3.new(x, 0, z)
					+ Vector3.new(math.cos(tau * b1), 0, math.sin(tau * b1)) * (b2 * palette.tuftRoot)
				local h = if leaf == 0 then height else height * between(palette.fanH)
				local w = if leaf == 0 then half else half * (0.72 + 0.28 * b3)
				local axis = Vector3.new(-bd.Z, 0, bd.X) + Vector3.xAxis * (if bd.Z > 0 then -1.2 else 1.2)
				local width = axis.Unit * w
				local floor = p - up * (if near then 0.026 else 0.042)
				local a, b = point(floor - width * 0.85), point(floor + width * 0.85)
				-- Same cubic spine as the web shader, sampled at t=0, 0.5, 1.
				local endPoint = (bd * math.sin(bm) + up * math.cos(bm)) * (1 - bm * 0.1)
				local tip = point(p + endPoint * h, not far)
				local column = columns[math.clamp(math.round(tone + bd.X * 0.42 + (b1 - 0.5) * 0.64), 1, 5)]
				local dark, mid, light = column[1], column[2], column[3]
				if near then
					local control = endPoint - (bd * math.sin(bm * 1.2) + up * math.cos(bm * 1.2)) * 0.34
					local knee = p + (up * 0.135 + control * 0.375 + endPoint * 0.125) * h
					local w1 = width * (0.5 ^ between(palette.fanTip) * 1.1)
					local c, d = point(knee - w1, 0.37), point(knee + w1, 0.37)
					tri(a, b, c, dark, dark, mid, "base")
					tri(b, d, c, dark, mid, mid, "knee")
					tri(c, d, tip, mid, mid, light)
				else
					tri(a, b, tip, mid, if far then mid else dark, light, leafUV)
				end
			end
		end
		if far then
			-- A five-petal flower is less than two pixels across here. Keep a
			-- tilted head in the same grass mesh until the baked drifts take over.
			local cream = shade(palette.fleck)
			for _ = 1, 154 do
				local x, z = rand(-7.1, 7.1), rand(-7.1, 7.1)
				local mass = math.noise(x * 0.23, z * 0.34, 2.7)
				if mass < -0.12 then
					continue
				end
				local roll = rand(0, 1)
				local tint = if roll < 0.22 then lilac elseif roll < 0.42 then cream else ivory
				for _ = 1, random:NextInteger(3, 9) do
					local u, v = x + rand(-0.9, 0.9), z + rand(-0.9, 0.9)
					root(u, v)
					aim(roll * tau)
					local pos = Vector3.new(u, rand(0.312, 0.443) + 0.13 * mass, v)
					-- One lead flower carries a whole group as it passes
					-- below the angular size of a petal (Meadow.farHeadPx).
					local lead = rand(0, 1) ^ 3.2
					local s = 0.071 + (palette.flowerR[2] * palette.flowerIslandGrow - 0.071) * lead
					local side = Vector3.new(s, 0, rand(-0.3, 0.3) * s)
					local stem = Vector3.new(0, 0.83 * s, -0.7 * s)
					fleck(pos, side, stem, tint, cream)
				end
			end
		end
	end
	local part = Mesh.part(m, kind, true)
	if skin then
		skin:Clone().Parent = part
	end
	-- A small nonzero transparency lets the colour map blend the moving
	-- canopy instead of clipping it at half opacity. The fine static marks
	-- blend into the ground's flower mask as they shrink below a pixel.
	if flower then
		part.Transparency = 0.052
	elseif canopy then
		part.TextureContent = canopy
		part.Transparency = 0.02
	elseif distant then
		part.Transparency = 0.87
	elseif kind == "far" then
		part.Transparency = 0.64
	elseif skin then
		part.Transparency = 0.01
	end
	for _, tail in swept do
		table.insert(grid, tail)
	end
	for _, item in grid do
		local bone = Instance.new("Bone")
		bone.Name, bone.CFrame, bone.Parent = item.name, Units.frame(item.frame), part
	end
	return part
end

function Blades.template(kind, variant)
	local key = kind .. variant
	if not cache[key] then
		cache[key] = grow(kind, variant)
	end
	return cache[key]
end
return Blades
