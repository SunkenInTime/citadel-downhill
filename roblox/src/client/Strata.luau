--!native
--!optimize 2
-- StoneMaterial displaces a GLB using one formation per cliff. Reuse the
-- original meshes and interpolate that displacement with skinning. Below
-- 34 m the only motion is the course grade, including the collision band.
local Units = require(script.Parent.Units)
local geology = require(game:GetService("ReplicatedStorage").Engine.world.geology)
local Strata = {}
local levels = { 0, 0.15, 0.36, 0.58, 0.74, 1 }
local grids = {}

local function smooth(a, b, v)
	local t = math.clamp((v - a) / (b - a), 0, 1)
	return t * t * (3 - 2 * t)
end

function Strata.grid(mesh, name, center, size)
	local span = size.Z + 0.27 * size.X
	local count = math.ceil(span / 9)
	local left = center.Z + center.X * 0.27 - 0.5 * span
	local start = center.Z - size.Z * 0.5
	local height = center.Y + size.Y * 0.5 - 34
	local step = span / count
	local nodes, ids = {}, {}
	local function node(z, t)
		local key = "Bed" .. (#nodes + 1)
		table.insert(nodes, { name = key, z = z, rise = t })
		table.insert(ids, mesh:AddBone({ Name = key, CFrame = CFrame.identity, Virtual = false }))
	end
	node(start, 0)
	node(start + size.Z, 0)
	for j = 2, #levels do
		for i = 0, count do
			local along = left + step * i
			node(along - 9 * 0.27, levels[j])
		end
	end
	grids[name] = { nodes = nodes, height = height }
	local bones, weights = table.create(4), table.create(4)
	local function pair(offset, level, u, v, factor)
		local index = 1
		if level > 1 then
			local cell = math.min(count - 1, math.floor(u))
			index = 3 + (level - 2) * (count + 1) + cell
			v = u - cell
		end
		bones[offset], bones[offset + 1] = ids[index], ids[index + 1]
		weights[offset], weights[offset + 1] = (1 - v) * factor, v * factor
	end
	return function(id, pos)
		local rise = math.clamp((pos.Y - 34) / height, 0, 1)
		local u = math.clamp((pos.Z + pos.X * 0.27 - left) / step, 0, count)
		local v = math.clamp((pos.Z - start) / size.Z, 0, 1)
		local j = 1
		while rise > levels[j + 1] do
			j += 1
		end
		local f = (rise - levels[j]) / (levels[j + 1] - levels[j])
		pair(1, j, u, v, 1 - f)
		pair(3, j + 1, u, v, f)
		mesh:SetVertexBones(id, bones)
		mesh:SetVertexBoneWeights(id, weights)
	end
end

function Strata.mount(part, name)
	for _, node in grids[name].nodes do
		local bone = Instance.new("Bone")
		bone.Name = node.name
		bone.Parent = part
	end
end

function Strata.fit(course, p, part)
	local grid = grids[part.Name]
	if not grid then return end
	local seed = if course.spine then course.spine.recipe.seed else course.seed
	local f = geology:formation(seed, geology:cliffCell(p.z))
	local worn = smooth(0.28, 0.84, f.bedding)
	local c, s = math.cos(p.rotY), math.sin(p.rotY)
	for _, node in grid.nodes do
		local rise = node.rise
		-- Three applies the instance matrix before the displacement.
		-- Follow the exposed face, nine metres into each outcrop.
		local along = p.z + c * node.z * p.sz - 9 * s * p.sx + 0.27 * 9
		local seam = math.sin(along * 0.043 + f.lean * 3) * 0.5 + 0.5
		local joint = math.abs(math.sin(along * 0.082 + f.rubble * 7))
		local bench = smooth(0.15, 0.36, rise) + smooth(0.58, 0.74, rise)
		local setback = rise * 10 * (1 - worn) + bench * 12 * worn
		local cut = (seam * 0.115 + joint * 0.055) * (1 - worn * 0.68)
		local bevel = math.max(rise - 0.67, 0) * worn * 0.53
		local x = (setback + (seam * 13 - 6 + f.lean * 12) * rise)
		local z = (f.lean * 25 + joint * 4 - 2) * rise
		local y = -(rise * cut + bevel) * grid.height * p.sy - p.shear * node.z * p.sz
		part[node.name].Transform = CFrame.new(Vector3.new(c * x - s * z, y, s * x + c * z) * Units.studs)
	end
end

return Strata
