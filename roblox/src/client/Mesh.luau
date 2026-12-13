-- Local rendering only. A player's bike and every surface use the shared
-- heightfield/contact solver. Decorative meshes never enter Roblox physics.
local assets = game:GetService("AssetService")
local storage = game:GetService("ReplicatedStorage")
local Data = require(script.Parent.Data)
local Aerial = require(script.Parent.Aerial)
local catalogue = game:GetService("HttpService"):JSONDecode(storage:WaitForChild("Manifest").Value)
local Mesh = { nodes = catalogue.nodes, bones = catalogue.bones, backs = catalogue.backs }
local white = Color3.new(1, 1, 1)
local cache = {}
local maps = {}
local loading = {}

local function pigment(map)
	if maps[map.id] then return maps[map.id] end
	local image = assert(assets:CreateEditableImage({Size=Vector2.new(map.size,map.size)}))
	image:WritePixelsBuffer(Vector2.zero,image.Size,Data.read(map.id))
	maps[map.id] = Mesh.freeze(image)
	return maps[map.id]
end

function Mesh.editable()
	-- A terrain conversion and an arriving player can briefly compete for
	-- the last editable slot. Conversions release it as soon as they finish.
	for _=1,15 do
		local mesh = assets:CreateEditableMesh()
		if mesh then return mesh end
		task.wait()
	end
	error("Studio could not allocate mesh memory. Close other playtests and retry.")
end

function Mesh.decorate(part)
	part.Anchored = true
	part.CanCollide = false
	part.CanTouch = false
	part.CanQuery = false
	part.CastShadow = false
	part.Material = Enum.Material.SmoothPlastic
	part.Color = white
	return part
end

-- Bake finished geometry into session-local content. Holding editable copies
-- of the whole city would exhaust the client's editable memory budget.
function Mesh.freeze(object)
	local result, content = assets:CreateDataModelContentAsync(Content.fromObject(object))
	object:Destroy()
	assert(result == Enum.CreateContentResult.Success, "Local geometry conversion: " .. result.Name)
	return content
end

function Mesh.part(mesh, name, doubleSided, dynamic)
	local content = if dynamic then Content.fromObject(mesh) else Mesh.freeze(mesh)
	local part = assets:CreateMeshPartAsync(content, {
		CollisionFidelity = Enum.CollisionFidelity.Box,
		RenderFidelity = Enum.RenderFidelity.Precise,
	})
	part.Name = name
	part.DoubleSided = doubleSided == true
	return Mesh.decorate(part)
end

-- A growable mesh reserves space for extra topology. Animation changes
-- positions and colours only, so keep a packed copy, with the same IDs.
function Mesh.animated(mesh, name)
	local fixed = assets:CreateEditableMeshAsync(Content.fromObject(mesh), {FixedSize=true})
	mesh:Destroy()
	assert(fixed, "Insufficient editable memory for " .. name)
	return Mesh.part(fixed,name,true,true),fixed
end

local function vertexBones(mesh, v, bytes, k, skeleton)
	local ids, weights, sum = {}, {}, 0
	for slot = 0, 3 do
		local w = buffer.readu8(bytes, k + slot + 4)
		if w > 0 then
			table.insert(ids, skeleton[buffer.readu8(bytes, k + slot)])
			table.insert(weights, w)
			sum += w
		end
	end
	for i = 1, #weights do weights[i] /= sum end
	mesh:SetVertexBones(v, ids)
	mesh:SetVertexBoneWeights(v, weights)
end

-- Positions are stored relative to the chunk centre. The original object
-- origin remains the transform pivot, even when the city spans eight chunks.
local function decode(chunk, rigged)
	local m = Mesh.editable()
	local size = Vector3.new(unpack(chunk.size))
	local center = Vector3.new(unpack(chunk.center))
	local bytes = Data.read(chunk.id)
	local verts, colors = table.create(chunk.vertices), table.create(chunk.vertices)
	local palette, skeleton, uvs = {}, {}, {}
	if rigged then
		for i, name in catalogue.bones do
			local bind = Vector3.new(unpack(catalogue.nodes[name].offset)) - center
			skeleton[i] = m:AddBone({ Name = name, CFrame = CFrame.new(bind), Virtual = false })
		end
	end
	local city = string.match(chunk.id,"^city") ~= nil
	local shear = string.match(chunk.id, "^wall") or string.match(chunk.id, "^aqueduct") or string.match(chunk.id, "^ramp") or string.match(chunk.id, "^parapet") or string.match(chunk.id, "^grille")
	if shear then
		for i, name in { "Uphill", "Downhill" } do
			skeleton[i] = m:AddBone({ Name = name, Virtual = false, CFrame = CFrame.new(0, 0, (1.5 - i) * size.Z) })
		end
	end
	local k = 0
	local scale = size / 65535
	for i = 1, chunk.vertices do
		local p = Vector3.new(buffer.readu16(bytes, k), buffer.readu16(bytes, k + 2), buffer.readu16(bytes, k + 4))
		local vertex = m:AddVertex(p * scale - size * 0.5)
		verts[i] = vertex
		local rgb = bit32.band(buffer.readu32(bytes, k + 6), 0xffffff)
		local id = palette[rgb]
		if not id or city then
			local col = Color3.fromRGB(bit32.band(rgb, 255), bit32.extract(rgb, 8, 8), bit32.rshift(rgb, 16))
			if city then
				local tint,uv=Aerial.encode(col,p.Y*scale.Y-size.Y*0.5+center.Y)
				uvs[i],col=m:AddUV(uv),tint
			end
			if not id then
				id = m:AddColor(col, 1)
				palette[rgb] = id
			end
		end
		colors[i] = id
		k += 9
		if chunk.texture then
			uvs[i] = m:AddUV(Vector2.new(buffer.readu16(bytes,k),buffer.readu16(bytes,k+2))/65535)
			k += 4
		elseif rigged then
			vertexBones(m, vertex, bytes, k, skeleton)
			k += 8
		elseif shear then
			local u = math.clamp(p.Z / 65535, 0.00001, 0.99999)
			m:SetVertexBones(vertex, skeleton)
			m:SetVertexBoneWeights(vertex, {u, 1 - u})
		end
	end
	local paint = table.create(3)
	for _ = 1, chunk.triangles do
		local a, b, c = buffer.readu16(bytes, k) + 1, buffer.readu16(bytes, k + 2) + 1, buffer.readu16(bytes, k + 4) + 1
		local face = m:AddTriangle(verts[a], verts[b], verts[c])
		paint[1], paint[2], paint[3] = colors[a], colors[b], colors[c]
		m:SetFaceColors(face, paint)
		if city or chunk.texture then m:SetFaceUVs(face, {uvs[a],uvs[b],uvs[c]}) end
		k += 6
	end
	assert(k == buffer.len(bytes), "Unexpected mesh length")
	local part = Mesh.part(m, chunk.id, rigged or string.match(chunk.id, "^pine") ~= nil or string.match(chunk.id, "^ship") ~= nil or string.match(chunk.id, "^alpine") ~= nil
		or string.match(chunk.id,"^lamp")~=nil or string.match(chunk.id,"^grille")~=nil or string.match(chunk.id,"^spruce")~=nil or string.match(chunk.id,"^shelf")~=nil)
	if chunk.texture then part.TextureContent=pigment(chunk.texture) end
	if city then part.TextureContent=Aerial.texture() end
	if shear then
		for i, name in { "Uphill", "Downhill" } do
			local bone = Instance.new("Bone")
			bone.Name = name
			bone.CFrame = CFrame.new(0, 0, (1.5 - i) * size.Z)
			bone.Parent = part
		end
	end
	if rigged then
		for _, name in catalogue.bones do
			local bone = Instance.new("Bone")
			bone.Name = name
			bone.CFrame = CFrame.new(Vector3.new(unpack(catalogue.nodes[name].offset)) - center)
			bone.Parent = part
		end
	end
	return { part = part, center = center, size = part.MeshSize }
end

function Mesh.prepare(name)
	-- Several ground tiles may ask for the same tree during its first
	-- conversion. Share the resulting geometry across the entire valley.
	while loading[name] do task.wait() end
	if cache[name] then return cache[name] end
	loading[name]=true
	local result = {}
	local ok,err = xpcall(function()
		for _, chunk in catalogue.meshes[name] do
			table.insert(result,decode(chunk,name=="rider"))
		end
	end,debug.traceback)
	loading[name]=nil
	if not ok then
		for _,chunk in result do chunk.part:Destroy() end
		error(err)
	end
	cache[name] = result
	return result
end

function Mesh.place(name, parent, transform, scale, tint)
	local parts = {}
	for _, item in Mesh.prepare(name) do
		local part = item.part:Clone()
		if scale then
			part.Size = item.size * scale
			if part:FindFirstChild("Uphill") then
				part.Uphill.CFrame = CFrame.new(part.Uphill.Position*scale)
				part.Downhill.CFrame = CFrame.new(part.Downhill.Position*scale)
			end
		end
		if tint then part.Color = tint end
		part.CFrame = transform * CFrame.new(item.center * (scale or Vector3.one))
		part.Parent = parent
		table.insert(parts, part)
	end
	return parts
end

function Mesh.kit(record, parent)
	local p = record
	local frame = CFrame.new(p.x, p.y, p.z) * CFrame.Angles(0, p.rotY, 0)
	local parts = Mesh.place(p.asset, parent, frame, Vector3.new(p.sx, p.sy, p.sz))
	if p.shear ~= 0 then
		for i, part in parts do
			if not part:FindFirstChild("Uphill") then continue end
			local center = cache[p.asset][i].center.Z * p.sz
			part.Uphill.Transform = CFrame.new(0, -p.shear * (center + part.Size.Z / 2), 0)
			part.Downhill.Transform = CFrame.new(0, -p.shear * (center - part.Size.Z / 2), 0)
		end
	end
	return parts
end

-- Pull the far range inside the sky. Scale each chunk *about the eye*,
-- including its centre, so the projected seam stays exactly on the same ray.
function Mesh.range(name, parts, eye, offset, layer)
	for i, item in cache[name] do
		local p = parts[i]
		local relative = item.center*10 + offset - eye
		local k = math.floor((516+layer*7) / (relative.Magnitude+item.size.Magnitude*4.1)*256)/256
		local size=item.size*(10*k)
		if math.abs(p.Size.X-size.X)>0.001 then p.Size=size end
		p.CFrame = CFrame.new(eye+relative*k)
	end
end

function Mesh.move(name, parts, transform, scale)
	for i, item in cache[name] do
		local part = parts[i]
		if scale then part.Size = item.size * scale end
		part.CFrame = transform * CFrame.new(item.center * (scale or Vector3.one))
	end
end

return Mesh
