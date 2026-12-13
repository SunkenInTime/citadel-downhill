-- Original district dyes and devices from GateStandards, on a rippling
-- mesh. A pinned edge and six moving cross-sections serve all three cuts.
local Units = require(script.Parent.Units)
local Mesh = require(script.Parent.Mesh)
local Data = require(script.Parent.Data)
local rng = require(game:GetService("ReplicatedStorage").Engine.core.rng)
local Regalia = {}
Regalia.__index = Regalia
local cloth = {}
local patterns = {}
local strips = 6
local sides = 12

local function texture(lane)
	if not patterns[lane] then
		local image =
			assert(game:GetService("AssetService"):CreateEditableImage({ Size = Vector2.new(256, 1024) }))
		image:WritePixelsBuffer(Vector2.zero, image.Size, Data.read("Regalia" .. lane))
		patterns[lane] = Mesh.freeze(image)
	end
	return patterns[lane]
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
		for _, side in { -1, 1 } do
			local cf = frame * CFrame.new(side * 11.96 * p.sx, 20.91 * p.sy, 2.55 * p.sz)
			hang(cf, 3 * p.sx, (14 - 4.3 * cut) * p.sy, false)
		end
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
		if (part.Position - eye * Units.studs).Magnitude > 210 * Units.studs then continue end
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
