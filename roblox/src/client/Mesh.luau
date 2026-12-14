--!native
--!optimize 2
-- Local rendering only. A player's bike and every surface use the shared
-- heightfield/contact solver. Decorative meshes never enter Roblox physics.
local Units = require(script.Parent.Units)
local assets = game:GetService("AssetService")
local storage = game:GetService("ReplicatedStorage")
local Data = require(script.Parent.Data)
local Finish = require(script.Parent.Finish)
local Aerial = require(script.Parent.Aerial)
local Strata = require(script.Parent.Strata)
local catalogue = game:GetService("HttpService"):JSONDecode(storage:WaitForChild("Manifest").Value)
local Mesh = {
	nodes = catalogue.nodes,
	bones = catalogue.bones,
	caster = catalogue.caster,
	propBoxes = catalogue.propBoxes,
	sunlight = catalogue.sunlight,
	backs = catalogue.backs,
	collar = catalogue.collar,
	moss = catalogue.moss,
	pennants = catalogue.pennants,
}
local white = Color3.new(1, 1, 1)
local cache = {}
local maps = {}
local loading = {}

-- Skyline workers share a frame budget. A whole 19k triangle carving
-- in one turn stalls the loading screen and Roblox's automatic quality
-- drops the highlights and smoothing during the first ride.
local frame, deadline = -1, 0
local function budget()
	if frame == time() and os.clock() >= deadline then task.wait() end
	if frame ~= time() then
		frame = time()
		deadline = os.clock() + 0.012
	end
end

-- A single 1024px upload needs 4 MiB of temporary editable memory.
-- The six sky faces, mountain ranges and grass layers can all request
-- one in the same frame. Share the staging slot and cache the frozen
-- result. Other builders can keep decoding geometry while this yields.
local staging = false
local function tryImage(size)
	-- A mesh conversion can temporarily hold both the working mesh
	-- and its frozen copy. Let that slot drain before failing a load.
	for _ = 1, 24 do
		local image = assets:CreateEditableImage({ Size = size })
		if image then return image end
		task.wait()
	end
	return nil
end

function Mesh.image(id, size)
	local image = tryImage(size)
	if not image then error("Cannot allocate texture " .. id) end
	return image
end

local function upload(id, size)
	local bytes = Data.read(id)
	local image = tryImage(size)
	if not image then return nil end
	image:WritePixelsBuffer(Vector2.zero, size, bytes)
	return Mesh.freeze(image)
end

-- Only an exhausted editable image budget returns nil. Missing data,
-- invalid pixels and failed content conversions still fail the load.
local function tryTexture(id, size, streaming)
	while staging and not maps[id] do
		task.wait()
	end
	if maps[id] then
		return maps[id]
	end
	staging = true
	local ok, content = pcall(upload, id, size)
	staging = false
	if not ok then
		error(content)
	end
	if not streaming then maps[id] = content end
	return content
end

function Mesh.texture(id, size, streaming)
	local content = tryTexture(id, size, streaming)
	if not content then error("Cannot allocate texture " .. id) end
	return content
end

local function pigment(map) return Mesh.texture(map.id, Vector2.new(map.size, map.size)) end

-- The budget for growable geometry is shared across every loader. A
-- packed waterfall needs a little extra room while both copies exist.
-- Keep that headroom even when several tile and skyline workers wake up
-- on the same frame. Retire the slot as soon as the mesh is frozen.
local building, count, capacity = {}, 0, 2

-- Once the valley's normal maps and the animated fabric are resident,
-- two simultaneous growable meshes can exhaust Studio's editable pool.
-- The packed tile editors, decoding and frozen meshes can still run in
-- parallel. Only creation of new topology has to wait for this slot.
function Mesh.reserveForRide() capacity = 1 end

function Mesh.editable()
	for _ = 1, 24 do
		while count >= capacity do
			-- Recover unfinished work if a streaming builder failed between
			-- allocation and conversion, without evicting a slow live task.
			for object, thread in building do
				if coroutine.status(thread) == "dead" then
					Mesh.release(object)
				end
			end
			if count >= capacity then
				task.wait()
			end
		end
		local mesh = assets:CreateEditableMesh()
		if mesh then
			building[mesh] = coroutine.running()
			count += 1
			return mesh
		end
		task.wait()
	end
	error("Studio could not allocate mesh memory. Close other playtests and retry.")
end

function Mesh.release(object)
	if building[object] then
		building[object] = nil
		count -= 1
	end
	object:Destroy()
end

-- Keep this rig in its own render cluster. Moving a skinned model
-- between spatial cells or loading the next wall must not stall its pose.
-- These models are drawn locally and never run character physics.
function Mesh.isolate(model)
	local rig = Instance.new("Humanoid")
	rig.EvaluateStateMachine = false
	rig.RequiresNeck = false
	rig.BreakJointsOnDeath = false
	rig.DisplayDistanceType = Enum.HumanoidDisplayDistanceType.None
	rig.Parent = model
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
function Mesh.freeze(object, retain)
	local ok, result, content = pcall(assets.CreateDataModelContentAsync, assets, Content.fromObject(object))
	if not retain then
		Mesh.release(object)
	end
	if not ok then
		error(result)
	end
	assert(result == Enum.CreateContentResult.Success, "Local geometry conversion: " .. result.Name)
	return content
end

function Mesh.fromContent(content, name, doubleSided)
	local part = assets:CreateMeshPartAsync(content, {
		CollisionFidelity = Enum.CollisionFidelity.Box,
		RenderFidelity = Enum.RenderFidelity.Precise,
	})
	part.Name = name
	part.Size *= Units.studs
	part.DoubleSided = doubleSided == true
	return Mesh.decorate(part)
end

function Mesh.part(mesh, name, doubleSided, dynamic)
	local content = if dynamic then Content.fromObject(mesh) else Mesh.freeze(mesh)
	return Mesh.fromContent(content, name, doubleSided)
end

-- A growable mesh reserves space for extra topology. Animation changes
-- positions and colours only, so keep a packed copy, with the same IDs.
function Mesh.fixed(mesh, name)
	local fixed
	for _ = 1, 12 do
		local ok, result = pcall(assets.CreateEditableMeshAsync, assets, Content.fromObject(mesh), { FixedSize = true })
		if not ok then
			Mesh.release(mesh)
			error(result)
		end
		fixed = result
		if fixed then
			break
		end
		task.wait()
	end
	Mesh.release(mesh)
	assert(fixed, "Insufficient editable memory for " .. name)
	return fixed
end

function Mesh.animated(mesh, name)
	local fixed = Mesh.fixed(mesh, name)
	return Mesh.part(fixed, name, true, true), fixed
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
	for i = 1, #weights do
		weights[i] /= sum
	end
	mesh:SetVertexBones(v, ids)
	mesh:SetVertexBoneWeights(v, weights)
end

-- Submit one indexed draw at a time. The importer expands a vertex at
-- every normal, colour or UV seam. All attributes can therefore use the
-- same triangle indices. Refill the corner arrays after each batch.
local function connect(mesh, data, offset, count, vertices, colors, normals, uvs)
	local triangles = table.create(count)
	local function corners(ids)
		local k = offset
		for i = 1, count do
			if i % 2048 == 1 then budget() end
			local tri = triangles[i] or table.create(3)
			tri[1] = ids[buffer.readu16(data, k) + 1]
			tri[2] = ids[buffer.readu16(data, k + 2) + 1]
			tri[3] = ids[buffer.readu16(data, k + 4) + 1]
			triangles[i] = tri
			k += 6
		end
		return triangles
	end
	local faces = mesh:BatchAdd(Enum.MeshAttribute.Face, corners(vertices))
	if colors then mesh:BatchSetFaceAttributes(faces, corners(colors)) end
	if normals then mesh:BatchSetFaceAttributes(faces, corners(normals)) end
	if uvs then mesh:BatchSetFaceAttributes(faces, corners(uvs)) end
end

-- Positions are stored relative to the chunk centre. The original object
-- origin remains the transform pivot, even when the city spans many chunks.
local function decode(chunk, lights)
	local rigged = chunk.joints ~= nil
	local pennant = rigged and chunk.id:match("^ship") ~= nil
	local finish = chunk.finish
	local lightmap = finish and finish.lightmap
	local light = lightmap and lights[lightmap.id]
	-- SurfaceAppearance masks opaque MeshPart textures. Baked limestone
	-- uses its original normals and a local colour texture. Bronze and
	-- the other PBR materials keep their own roughness and metal maps.
	local skin = finish and not lightmap and Finish.template(finish, chunk.texture)
	if chunk.id:find("Moss", 1, true) then
		skin = Finish.template({ id = "Lichen", roughness = 1, haze = 0.22, skyFill = true })
	end
	local mapped = chunk.texture or lightmap or (finish and finish.normal)
	local m = Mesh.editable()
	local normals = if finish then table.create(chunk.vertices) else nil
	local normalCache = {}
	local size = Vector3.new(unpack(chunk.size))
	local center = Vector3.new(unpack(chunk.center))
	local bytes = Data.read(chunk.id)
	local verts, colors = table.create(chunk.vertices), table.create(chunk.vertices)
	local palette, skeleton, uvs = {}, {}, {}
	if rigged then
		for _, i in chunk.joints do
			local name = if pennant then "Pin" .. i else catalogue.bones[i]
			-- A small skinned part can be narrower than a rest offset.
			-- Bake the change of pivot into its pose, never into this
			-- bind frame: small off-centre binds displace the skin.
			skeleton[i] = m:AddBone({ Name = name, CFrame = CFrame.identity, Virtual = false })
		end
	end
	local city = string.match(chunk.id, "^city") ~= nil
	-- The distant citadel uses an irradiance lookup including its own
	-- cast shadows, gold-hour stone bands and aerial perspective. Sample
	-- skylight on that layer without relighting every bevel a second time.
	local range = chunk.id:match("^alpine") ~= nil
	if city or range then normals = table.create(chunk.vertices, m:AddNormal(Vector3.yAxis)) end
	local shelf = string.match(chunk.id, "^shelf") ~= nil
	if shelf then
		skin = Finish.template({ id = "Shelf", roughness = 0.89, skyFill = true }, { id = "ShelfGrain", size = 256 })
	end
	local displace = if chunk.id:find("cliff", 1, true) then Strata.grid(m, chunk.id, center, size) else nil
	local shear = string.match(chunk.id, "^wall")
		or string.match(chunk.id, "^aqueduct")
		or string.match(chunk.id, "^ramp")
		or string.match(chunk.id, "^parapet")
		or string.match(chunk.id, "^grille")
	if shear then
		for i, name in { "Uphill", "Downhill" } do
			skeleton[i] = m:AddBone({ Name = name, Virtual = false, CFrame = CFrame.new(0, 0, (1.5 - i) * size.Z) })
		end
	end
	local batch = not (rigged or shear or displace)
	local k = 0
	local scale = size / 65535
	for i = 1, chunk.vertices do
		if i % 512 == 1 then budget() end
		local p = Vector3.new(buffer.readu16(bytes, k), buffer.readu16(bytes, k + 2), buffer.readu16(bytes, k + 4))
		local position = p * scale - size * 0.5
		local vertex = if batch then position else m:AddVertex(position)
		if displace then
			displace(vertex, center + p * scale - size * 0.5)
		end
		verts[i] = vertex
		local rgb = bit32.band(buffer.readu32(bytes, k + 6), 0xffffff)
		k += 9
		if mapped then
			local st = if rigged
				then Vector2.new(buffer.readi16(bytes, k), buffer.readi16(bytes, k + 2)) / 1024
				else Vector2.new(buffer.readu16(bytes, k), buffer.readu16(bytes, k + 2)) / 65535
			uvs[i] = st
			k += 4
			-- The atlas multiplies the vertex colour. Use white only over
			-- painted charts, leaving the small ornaments vertex-lit.
			if light and st.Y >= lightmap.chartV then rgb = 0xffffff end
		end
		local id = if city then nil else palette[rgb]
		-- The baked rock maps already contain their colours. Their GLB
		-- chunks have a neutral white tint, which is also the mesh default.
		if not chunk.texture and not id then
			local col = Color3.fromRGB(bit32.band(rgb, 255), bit32.extract(rgb, 8, 8), bit32.rshift(rgb, 16))
			if city then
				local tint, uv = Aerial.encode(col, p.Y * scale.Y - size.Y * 0.5 + center.Y)
				uvs[i], col = uv, tint
				-- The mist changes the same pigment with height. Cache the resulting dye.
				rgb = math.round(tint.R * 255) + 256 * math.round(tint.B * 255)
				id = palette[rgb]
			end
			if not id then
				id = m:AddColor(col, 1)
				palette[rgb] = id
			end
		end
		colors[i] = id
		if finish then
			local key = bit32.band(buffer.readu32(bytes, k), 0xffffff)
			local normal = normalCache[key]
			if not normal then
				local n = Vector3.new(
					buffer.readu8(bytes, k) - 128,
					buffer.readu8(bytes, k + 1) - 128,
					buffer.readu8(bytes, k + 2) - 128
				)
				normal = m:AddNormal(if n.Magnitude > 0 then n.Unit else Vector3.yAxis)
				normalCache[key] = normal
			end
			normals[i] = normal
			k += 3
		end
		if shelf then
			-- Match HangingValley's rock.zy + rock.x * 0.41 projection.
			local point = center + p * scale - size * 0.5
			uvs[i] = Vector2.new(point.Z + point.X * 0.41, point.Y + point.X * 0.41) / 32
		elseif rigged then
			vertexBones(m, vertex, bytes, k, skeleton)
			k += 8
		elseif shear then
			local u = math.clamp(p.Z / 65535, 0.00001, 0.99999)
			m:SetVertexBones(vertex, skeleton)
			m:SetVertexBoneWeights(vertex, { u, 1 - u })
		end
	end
	assert(k + chunk.triangles * 6 == buffer.len(bytes), "Unexpected mesh length")
	if batch then verts = m:BatchAdd(Enum.MeshAttribute.Vertex, verts) end
	local texels = if #uvs > 0 then m:BatchAdd(Enum.MeshAttribute.UV, uvs) else nil
	connect(m, bytes, k, chunk.triangles, verts, if chunk.texture then nil else colors, normals, texels)
	local part = Mesh.part(
		m,
		chunk.id,
		displace ~= nil
			or rigged
			or string.match(chunk.id, "^pine") ~= nil
			or string.match(chunk.id, "^ship") ~= nil
			or string.match(chunk.id, "^alpine") ~= nil
			or string.match(chunk.id, "^gate") ~= nil
			or string.match(chunk.id, "^verge") ~= nil
			or string.match(chunk.id, "^lamp") ~= nil
			or string.match(chunk.id, "^grille") ~= nil
			or string.find(chunk.id, "Moss", 1, true) ~= nil
			or string.match(chunk.id, "^spruce") ~= nil
			or shelf
	)
	part.CastShadow = (rigged and not pennant)
		or shear ~= nil
		or string.match(chunk.id, "^gate") ~= nil
		or string.match(chunk.id, "^cairn") ~= nil
		or string.match(chunk.id, "^turret") ~= nil
		or string.match(chunk.id, "^pine") ~= nil
	if skin then
		skin:Clone().Parent = part
	elseif light then
		-- Without the custom texture, native limestone adds coarse speckles
		-- over the carvings. Leave the fallback on the neutral base material.
		part.Material = Enum.Material.Limestone
		part.TextureContent = light
	elseif chunk.texture then
		part.TextureContent = pigment(chunk.texture)
	end
	if city then
		part.TextureContent = Aerial.texture()
	end
	if shelf and not skin then
		part.TextureContent = pigment({ id = "ShelfGrain", size = 256 })
	end
	if displace then
		Strata.mount(part, chunk.id)
	end
	if shear then
		for i, name in { "Uphill", "Downhill" } do
			local bone = Instance.new("Bone")
			bone.Name = name
			bone.CFrame = CFrame.new(0, 0, (1.5 - i) * size.Z * Units.studs)
			bone.Parent = part
		end
	end
	if rigged then
		for _, i in chunk.joints do
			local name = if pennant then "Pin" .. i else catalogue.bones[i]
			local bone = Instance.new("Bone")
			bone.Name = name
			bone.CFrame = CFrame.identity
			bone.Parent = part
		end
	end
	return { part = part, center = center, size = part.MeshSize }
end

-- Conversion releases the editable memory while Studio prepares the
-- immutable mesh. Keep a few independent chunks moving through that wait.
-- The array index must still match the exported geometry and bind pose.
local function prepareChunks(name, result)
	local chunks = catalogue.meshes[name]
	if chunks[1].texture and not chunks[1].finish then
		pigment(chunks[1].texture)
	end
	-- Resolve each atlas before reserving any growable meshes. A failed
	-- allocation must leave both halves of the aqueduct vertex-lit.
	local lights = {}
	for _, chunk in chunks do
		local map = chunk.finish and chunk.finish.lightmap
		if map and lights[map.id] == nil then
			lights[map.id] = tryTexture(map.id, Vector2.new(map.size, map.size)) or false
		end
	end
	local index, failure, remaining = 0, nil, math.min(3, #chunks)
	local function cook()
		while index < #chunks and not failure do
			index += 1
			local current = index
			result[current] = decode(chunks[current], lights)
		end
	end
	local function worker()
		local ok, err = xpcall(cook, debug.traceback)
		if not ok then
			failure = err
		end
		remaining -= 1
	end
	for _ = 2, remaining do
		task.defer(worker)
	end
	worker()
	while remaining > 0 do
		task.wait()
	end
	if failure then
		error(failure)
	end
end

function Mesh.prepare(name)
	-- Several ground tiles may ask for the same tree during its first
	-- conversion. Share the resulting geometry across the entire valley.
	while loading[name] do
		task.wait()
	end
	if cache[name] then
		return cache[name]
	end
	loading[name] = true
	local result = {}
	local ok, err = xpcall(prepareChunks, debug.traceback, name, result)
	loading[name] = nil
	if not ok then
		for _, chunk in result do
			chunk.part:Destroy()
		end
		error(err)
	end
	cache[name] = result
	return result
end

-- Decode the independent skyline and rampart pieces while the viewport,
-- course and GUI start up. Mesh.editable still limits simultaneous builds.
-- The first use of a piece joins an in-flight conversion in Mesh.prepare.
function Mesh.preloadScenery()
	local queue = {}
	for name in catalogue.meshes do
		if
			name == "city"
			or name == "meridian"
			or name:match("^alpine")
			or name:match("^ship")
			or name:match("^wall")
			or name:match("^turret")
			or name:match("^cliff")
			or name:match("^gate")
		then
			table.insert(queue, name)
		end
	end
	table.sort(queue)
	local function warm()
		while #queue > 0 do
			-- Under memory pressure, leave the rest to on-demand loading.
			-- A required piece is retried there with normal error reporting.
			local ok = pcall(Mesh.prepare, table.remove(queue))
			if not ok then
				table.clear(queue)
			end
		end
	end
	for _ = 1, 3 do
		task.defer(warm)
	end
end

function Mesh.place(name, parent, transform, scale, tint)
	local parts = {}
	for _, item in Mesh.prepare(name) do
		local part = item.part:Clone()
		if scale then
			part.Size = item.size * scale * Units.studs
			if part:FindFirstChild("Uphill") then
				part.Uphill.CFrame = CFrame.new(part.Uphill.Position * scale)
				part.Downhill.CFrame = CFrame.new(part.Downhill.Position * scale)
			end
		end
		if tint then
			part.Color = tint
		end
		part.CFrame = Units.frame(transform * CFrame.new(item.center * (scale or Vector3.one)))
		part.Parent = parent
		table.insert(parts, part)
	end
	return parts
end

function Mesh.kit(record, parent)
	local p = record
	local frame = CFrame.new(p.x, p.y, p.z) * CFrame.Angles(0, p.rotY, 0)
	local asset = p.asset
	if asset == "gate" then
		asset = if p.rotY > 0.21
			then "gateSun"
			elseif p.rotY < -0.21 then "gateShade"
			elseif p.rotY > 0.023 then "gateBright"
			else asset
	end
	local parts = Mesh.place(asset, parent, frame, Vector3.new(p.sx, p.sy, p.sz))
	if p.shear ~= 0 then
		for i, part in parts do
			if not part:FindFirstChild("Uphill") then
				continue
			end
			local center = cache[asset][i].center.Z * p.sz * Units.studs
			part.Uphill.Transform = CFrame.new(0, -p.shear * (center + part.Size.Z / 2), 0)
			part.Downhill.Transform = CFrame.new(0, -p.shear * (center - part.Size.Z / 2), 0)
		end
	end
	return parts
end

function Mesh.move(name, parts, transform, scale)
	for i, item in cache[name] do
		local part = parts[i]
		if scale then
			part.Size = item.size * scale * Units.studs
		end
		part.CFrame = Units.frame(transform * CFrame.new(item.center * (scale or Vector3.one)))
	end
end

return Mesh
