--!native
--!optimize 2
-- Turns the packed geometry into MeshParts. Every model is built once and cloned from then on, so a
-- thousand pines share one mesh on the GPU.
local assets = game:GetService("AssetService")
local Units = require(game:GetService("ReplicatedStorage").Park.Units)
local S = Units.studs
local Meshes = { parts = {}, centers = {} }
local A = Enum.MeshAttribute

--- Fills `mesh` with one packed model and returns it frozen.
local function build(mesh, bytes, m)
	local at, nv, nt, nc = m[2], m[3], m[4], m[5]
	local sx, sy, sz = m[9] * S, m[10] * S, m[11] * S
	local pos, colors, alphas = table.create(nv), table.create(nc), table.create(nc, 1)
	for i = 1, nv do
		pos[i] = Vector3.new((buffer.readu16(bytes, at) / 65535 - 0.5) * sx, (buffer.readu16(bytes, at + 2) / 65535 - 0.5) * sy, (buffer.readu16(bytes, at + 4) / 65535 - 0.5) * sz)
		at += 6
	end
	for i = 1, nc do
		colors[i] = Color3.fromRGB(buffer.readu8(bytes, at), buffer.readu8(bytes, at + 1), buffer.readu8(bytes, at + 2))
		at += 3
	end
	mesh:Clear()
	local v, c = mesh:BatchAdd(A.Vertex, pos), mesh:BatchAdd(A.Color, colors, alphas)
	local faces, paint, normals, kept = table.create(nt), table.create(nt), table.create(nt), at + nt * 6
	for i = 1, nt do
		local a, b, d = buffer.readu16(bytes, at) + 1, buffer.readu16(bytes, at + 2) + 1, buffer.readu16(bytes, at + 4) + 1
		local n = (pos[b] - pos[a]):Cross(pos[d] - pos[a])
		normals[i] = if n.Magnitude > 1e-9 then n.Unit else Vector3.yAxis
		faces[i] = { v[a], v[b], v[d] }
		paint[i] = { c[buffer.readu16(bytes, kept) + 1], c[buffer.readu16(bytes, kept + 2) + 1], c[buffer.readu16(bytes, kept + 4) + 1] }
		at += 6
		kept += 6
	end
	local f, flat = mesh:BatchAdd(A.Face, faces), mesh:BatchAdd(A.Normal, normals)
	for i = 1, nt do local n = flat[i]; flat[i] = { n, n, n } end
	mesh:BatchSetFaceAttributes(f, flat)
	mesh:BatchSetFaceAttributes(f, paint)
	-- Freeze it: an editable copy of the island would use up a phone's whole allowance.
	local result, content = assets:CreateDataModelContentAsync(Content.fromObject(mesh))
	assert(result == Enum.CreateContentResult.Success, m[1] .. ": " .. result.Name)
	return content
end
local function shape(content, m)
	local part = assets:CreateMeshPartAsync(content, { CollisionFidelity = Enum.CollisionFidelity.Box, RenderFidelity = Enum.RenderFidelity.Precise })
	part.Name = m[1]
	part.Anchored, part.CanCollide, part.CanQuery, part.CanTouch, part.CastShadow = true, false, false, false, false
	part.Material, part.Color = Enum.Material.SmoothPlastic, Color3.new(1, 1, 1)
	return part
end

--- Builds every mesh in the list. Freezing one and making its part each cost a frame of waiting, so a
--- few workers overlap them. Each keeps one editable mesh and refills it: that is all the memory it takes.
--- Returns once the first `need` are in; the rest carry on arriving.
function Meshes.load(bytes, list, need, progress)
	local next, failed, workers = 1, nil, 0
	local ready = 0
	local function finish(m, content, index)
		local ok, part = pcall(shape, content, m)
		if not ok then
			-- One missing tree is a missing tree. Only what the island cannot start without stops it.
			if index <= need then failed = part else warn(part) end
			return
		end
		Meshes.parts[m[1]], Meshes.centers[m[1]] = part, Vector3.new(m[6], m[7], m[8]) * S
		if index <= need then ready += 1 end
		progress(math.min(1, ready / need))
	end
	for _ = 1, 7 do
		local mesh = assets:CreateEditableMesh()
		if not mesh then break end
		workers += 1
		task.spawn(function()
			while next <= #list and not failed do
				local m = list[next]
				local index = next
				next += 1
				local ok, content = pcall(build, mesh, bytes, m)
				if ok then task.spawn(finish, m, content, index)
				else
					warn(content)
					if index <= need then failed = content end
				end
			end
			mesh:Destroy()
		end)
	end
	assert(workers > 0, "No memory to build the island")
	while ready < need do
		if failed then error(failed) end
		task.wait()
	end
end

--- A copy of a model. `cf` is where its origin goes.
function Meshes.clone(id, cf, scale, tint)
	local from = Meshes.parts[id]
	if not from then return nil end
	local p = from:Clone()
	scale = scale or 1
	if scale ~= 1 then p.Size = from.Size * scale end
	if tint then p.Color = tint end
	p.CFrame = cf * CFrame.new(Meshes.centers[id] * scale)
	return p
end
return Meshes
