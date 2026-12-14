--!native
--!optimize 2
-- Use the original district dyes and devices. The two broad standards on
-- a gate have their own cloth grid. Small pennants share a skinned mesh.
local Units = require(script.Parent.Units)
local Mesh = require(script.Parent.Mesh)
local rng = require(game:GetService("ReplicatedStorage").Engine.core.rng)
local Regalia = {}
Regalia.__index = Regalia
local cloth = {}
local strips = 6
local sides = 12

local function texture(lane) return Mesh.texture("Regalia" .. lane, Vector2.new(256, 1024)) end

-- The hanging standards in GateStandards.ts form one 12 x 30 grid
-- on each jamb. The complete pair shares a draw and a dye. Keep its
-- hem, fixed seam, travelling folds and woven highlights in sync.
local rows = 30
local dyes = {}
for i = 0, 96 do
	local k = math.sqrt(0.55 + i * 0.008)
	dyes[i] = Color3.new(math.min(1, k), math.min(1, 0.99 * k), math.min(1, 0.94 * k))
end

local function flutter(item, t)
	local phase = 6 * item.cut - t * 2.4
	for i, point in item.grid do
		local wave = math.sin(phase + point.phase)
		local fold = math.sin(point.fold + 1.7 * wave)
		local z = point.drop * (0.72 + 0.49 * wave + 0.21 * fold) - 0.71
		item.positions[i] = Vector3.new(point.x, point.y, z)
		local tone = math.round((0.38 + fold * 0.25 + wave * 0.13) * 125)
		item.dye[i] = dyes[tone]
	end
	item.mesh:BatchSetValues(item.vertices, item.positions)
	item.mesh:BatchSetValues(item.colors, item.dye)
end

local function standards(parent, frame, p, cut, lane)
	local m = Mesh.editable()
	local count = 2 * (sides + 1) * (rows + 1)
	local grid, vertices, colors = table.create(count), table.create(count), table.create(count)
	-- The original cloth shader carries the light on the wave. A stable
	-- skylight normal avoids a second, plastic glint across the weave.
	local sky = m:AddNormal(Vector3.yAxis)
	local function face(a, b, c)
		local f = m:AddTriangle(vertices[a], vertices[b], vertices[c])
		m:SetFaceUVs(f, { grid[a].uv, grid[b].uv, grid[c].uv })
		m:SetFaceNormals(f, { sky, sky, sky })
		m:SetFaceColors(f, { colors[a], colors[b], colors[c] })
	end
	for _, side in { -1, 1 } do
		for row = 0, rows do
			local drop = row / rows
			for column = 0, sides do
				local u = column / sides
				local x = side * 11.96 + 3 * (u - 0.5)
				local hem = (1 - math.abs(2 * u - 1)) * drop ^ 6
				local i = #grid + 1
				vertices[i] = m:AddVertex(Vector3.new(x, 7 - drop * 14, (drop - 0.5) * 1.42))
				colors[i] = m:AddColor(Color3.new(1, 1, 1), 1)
				grid[i] = {
					x = x,
					y = (0.5 - drop) * (14 - 4.3 * cut) + (1.72 - 3.36 * cut) * hem,
					drop = drop,
					phase = drop * 10 + x * 0.42,
					fold = u * 13,
					uv = m:AddUV(Vector2.new(0.015 + u * 0.97, drop)),
				}
				if row > 0 and column > 0 then
					local a = i - sides - 2
					face(a, i - 1, i)
					face(a, i, a + 1)
				end
			end
		end
	end
	local part, mesh = Mesh.animated(m, "Standards")
	local item = {
		grid = grid,
		mesh = mesh,
		cut = cut,
		nextWave = 0,
		vertices = vertices,
		colors = colors,
		positions = table.create(count),
		dye = table.create(count),
	}
	flutter(item, 0)
	part.Material = Enum.Material.Fabric
	part.TextureContent = texture(lane)
	part.Size *= Vector3.new(p.sx, p.sy, p.sz)
	part.CFrame = Units.frame(frame * CFrame.new(0, (13.91 + 2.15 * cut) * p.sy, 3.26 * p.sz))
	part.Parent = parent
	part.Destroying:Once(function() mesh:Destroy() end)
	return part, item
end

local function silk(cut)
	local mesh = Mesh.editable()
	local ribs, verts, uvs, colors = {}, {}, {}, {}
	for i = 0, strips do
		ribs[i] = mesh:AddBone({ Name = "Weft" .. i, CFrame = CFrame.new(0, -i / strips, 0), Virtual = false })
	end
	local function tri(a, b, c)
		local f = mesh:AddTriangle(verts[a], verts[b], verts[c])
		mesh:SetFaceUVs(f, { uvs[a], uvs[b], uvs[c] })
		mesh:SetFaceColors(f, { colors[a], colors[b], colors[c] })
	end
	for row = 0, strips * 3 do
		local v = row / (strips * 3)
		local j = math.min(strips - 1, math.floor(row / 3))
		local bones, weights = { ribs[j], ribs[j + 1] }, { 1 - (v * strips - j), v * strips - j }
		for column = 0, sides do
			local u = column / sides
			local split = (1 - math.abs(2 * u - 1)) * cut * v ^ 6
			local fold = math.sin(u * 13 + 1.7 * math.sin(v * 10))
			local k = #verts + 1
			local intensity = math.clamp(0.89 + fold * 0.24 + math.sin(v * 10) * 0.09, 0.48, 1)
			colors[k] = mesh:AddColor(Color3.new(intensity, intensity, intensity), 1)
			uvs[k] = mesh:AddUV(Vector2.new(0.015 + u * 0.97, v))
			local id = mesh:AddVertex(Vector3.new(u - 0.5, -v + split, v * (0.16 + fold * 0.061)))
			mesh:SetVertexBones(id, bones)
			mesh:SetVertexBoneWeights(id, weights)
			verts[k] = id
			if row > 0 and column > 0 then
				local start = k - sides - 2
				tri(start, k - 1, k)
				tri(start, k, start + 1)
			end
		end
	end
	local part = Mesh.part(mesh, "Standard", true)
	for i = 0, strips do
		local bone = Instance.new("Bone")
		bone.CFrame = CFrame.new(0, -i / strips, 0)
		bone.Name, bone.Parent = "Weft" .. i, part
	end
	return part
end

local function pattern(z, seed)
	local district = math.floor((-z + 77 + 38 * math.sin(z / 154)) / 207)
	local pick = district * 2 + math.floor(rng:hash2(district, 107, seed) * 2) + 1
	return pick % 5, rng:hash2(math.round(z), 191, seed) * 0.99
end

function Regalia.new(course)
	return setmetatable({
		seed = if course.spine then course.spine.recipe.seed else course.seed,
		flags = {},
		nextWave = 0,
	}, Regalia)
end

function Regalia:mount(p, parent, frame)
	local lane, cut = pattern(p.z, self.seed)
	local function hang(cf, width, height, flying)
		local notch = if cut < 0.33 then 0.146 elseif cut > 0.66 then -0.14 else 0.03
		if not cloth[notch] then cloth[notch] = silk(notch) end
		local part = cloth[notch]:Clone()
		part.TextureContent = texture(lane)
		local size = Vector3.new(width, height, if flying then 5.6 else width)
		part.Size = part.MeshSize * size * Units.studs
		-- Bone bind coordinates remain in studs even on a scaled mesh.
		for _, bone in part:GetChildren() do
			bone.CFrame = CFrame.new(bone.Position * size * Units.studs)
		end
		part.CFrame, part.Parent = Units.frame(cf), parent
		local ribs = table.create(strips)
		for k = 1, strips do
			ribs[k] = part["Weft" .. k]
		end
		self.flags[part] = {
			ribs = ribs,
			amplitude = if flying then 0.52 else 0.26,
			phase = cut * 6 + cf.X * 0.42,
			rate = if flying then 2.74 else 2.4,
		}
	end
	if p.asset == "gate" then
		local part, item = standards(parent, frame, p, cut, lane)
		self.flags[part] = item
		return
	end
	if p.corner then return end
	local function rand(n) return rng:hash2(math.round(p.z), n, self.seed) end
	local district = rng:vnoise(p.z / 177, 32, self.seed)
	if p.asset == "turretL" or p.asset == "turretLB" then
		if rand(1) > 0.43 + district * 0.55 then return end
		local angle = rand(2) * 0.9 - 0.45
		local x = p.x + 5.13 * p.sx * math.cos(angle)
		local z = p.z + 5.13 * p.sz * math.sin(angle)
		local size = 0.87 + rand(3) * 0.76
		local base = CFrame.new(x, p.y + 16.76 * p.sy, z)
		Mesh.place("lamp", parent, base, Vector3.new(1, size, 1))
		local along = Vector3.new(-1.2, 0, 5.5 + 4 * rand(4))
		local fly = CFrame.fromMatrix(base.Position + Vector3.yAxis * 6.84 * size, Vector3.yAxis, along.Unit)
		hang(fly, 2.03 * size, along.Magnitude, true)
	elseif rand(6) < 0.14 + district * 0.27 then
		local pair = rand(7) < district
		for _, position in if pair then { 6, 18 } else { if rand(9) < 0.5 then 7 else 17 } do
			local d = position * p.sz
			local seam = frame * CFrame.new(-0.27, 11.96 + d * p.shear, -d) * CFrame.Angles(0, -math.pi / 2, 0)
			hang(seam, if pair then 2.04 else 2.84, 5.5 + 3.2 * rand(10), false)
		end
	end
end

function Regalia:update(t, eye)
	if t >= self.nextWave - 1 and t < self.nextWave then return end
	self.nextWave = t + 1 / 30
	for part, item in self.flags do
		if not part.Parent then
			self.flags[part] = nil
			continue
		end
		local distance = (part.Position - eye * Units.studs).Magnitude / Units.studs
		if distance > 210 then continue end
		if item.grid then
			if distance < 74 or t >= item.nextWave or t < item.nextWave - 1 then
				flutter(item, t)
				item.nextWave = t + (if distance < 142 then 1 / 15 else 1 / 10)
			end
			continue
		end
		for k, bone in item.ribs do
			local v = k / strips
			local phase = 10 * v + item.phase - t * item.rate
			bone.Transform = CFrame.new(
				0,
				0.009 * v * math.cos(phase) * Units.studs,
				item.amplitude * v * math.sin(phase) * Units.studs
			) * CFrame.Angles(0, 0.1 * v * math.cos(0.8 * phase), 0)
		end
	end
end
return Regalia
