--!native
--!optimize 2
-- Local points repeat down the Endless course. Each tree belongs to the
-- same projection as its root, so it never floats above distant slopes.
local storage = game:GetService("ReplicatedStorage")
local HttpService = game:GetService("HttpService")
local Mesh = require(script.Parent.Mesh)
local Data = require(script.Parent.Data)
local raw = Data.read("Spruces")
local data = HttpService:JSONDecode(buffer.tostring(raw))
local Forest = { step = data.period / 100 }
local sites = {}

local function index(points, rim)
	for i = 1, #points, 5 do
		local x, z = points[i], points[i + 1]
		local k = math.floor(z / Forest.step)
		local slot = k % 100
		local group = sites[slot]
		if not group then
			group = {}
			sites[slot] = group
		end
		local scale = points[i + 3]
		table.insert(group, {
			x = x, z = z % Forest.step, theta = points[i + 2], turn = math.floor(k / 100),
			rim = rim,
			name = if rim then "spruce" else "pine" .. (math.floor(i / 5) % 3 + 1),
			sx = if rim then points[i + 4] else scale,
			sy = scale,
			sz = if rim then points[i + 4] else scale,
			scale = if rim then Vector3.new(points[i + 4], scale, points[i + 4]) else Vector3.one * scale,
			bury = if rim then 0.25 + scale * 0.25 else scale * 1.1,
		})
	end
end
index(data.rim, true)
index(data.far, false)

-- Decode spruce raw geometry once so dense rim-tree tiles merge dozens of
-- spruces into a single frozen MeshPart (cutting 1000+ parts to ~25).
local spruceGeom
local function getSpruceGeometry()
	if spruceGeom then return spruceGeom end
	local manifest = HttpService:JSONDecode(storage:WaitForChild("Manifest").Value)
	local chunk = manifest.meshes.spruce[1]
	local bytes = Data.read(chunk.id)
	local vCount, tCount = chunk.vertices, chunk.triangles
	local cx, cy, cz = chunk.center[1], chunk.center[2], chunk.center[3]
	local sx, sy, sz = chunk.size[1], chunk.size[2], chunk.size[3]
	local scaleX, scaleY, scaleZ = sx / 65535, sy / 65535, sz / 65535
	local halfX, halfY, halfZ = sx * 0.5, sy * 0.5, sz * 0.5

	local vx, vy, vz = table.create(vCount), table.create(vCount), table.create(vCount)
	local vCol = table.create(vCount)
	local colors = {}
	local colorMap = {}
	local k = 0
	for i = 1, vCount do
		vx[i] = buffer.readu16(bytes, k) * scaleX - halfX + cx
		vy[i] = buffer.readu16(bytes, k + 2) * scaleY - halfY + cy
		vz[i] = buffer.readu16(bytes, k + 4) * scaleZ - halfZ + cz
		local rgb = bit32.band(buffer.readu32(bytes, k + 6), 0xffffff)
		local ci = colorMap[rgb]
		if not ci then
			ci = #colors + 1
			colorMap[rgb] = ci
			colors[ci] = Color3.fromRGB(bit32.band(rgb, 255), bit32.extract(rgb, 8, 8), bit32.rshift(rgb, 16))
		end
		vCol[i] = ci
		k += 9
	end
	local ta, tb, tc = table.create(tCount), table.create(tCount), table.create(tCount)
	for i = 1, tCount do
		ta[i] = buffer.readu16(bytes, k) + 1
		tb[i] = buffer.readu16(bytes, k + 2) + 1
		tc[i] = buffer.readu16(bytes, k + 4) + 1
		k += 6
	end
	spruceGeom = {
		vCount = vCount, tCount = tCount,
		vx = vx, vy = vy, vz = vz,
		vCol = vCol, colors = colors,
		ta = ta, tb = tb, tc = tc,
	}
	return spruceGeom
end

-- Direct buffer read matching Heightfield:heightAt without metatable overhead.
local function fastHeightAt(hf, hData, x, z)
	local nx, nz, cell = hf.nx, hf.nz, hf.cell
	local fc = (x - hf.x0) / cell
	local fr = (hf.z0 - z) / cell
	local rowLo, rowHi = hf.rowLo, hf.rowHi - 1.001
	if fr < rowLo then fr = rowLo elseif fr > rowHi then fr = rowHi end
	local extra = 0
	local maxC = nx - 1.001
	if fc < 0 then
		extra = fc * cell * 0.035
		fc = 0
	elseif fc > maxC then
		fc = maxC
	end
	local c = math.floor(fc)
	local r = math.floor(fr)
	local u = fc - c
	local v = fr - r
	local pr0 = (r % nz + nz) % nz
	local pr1 = ((r + 1) % nz + nz) % nz
	local c0 = if c < 0 then 0 elseif c >= nx then nx - 1 else c
	local c1 = if c + 1 < 0 then 0 elseif c + 1 >= nx then nx - 1 else c + 1
	local h00 = buffer.readf32(hData, (pr0 * nx + c0) * 4)
	local h10 = buffer.readf32(hData, (pr0 * nx + c1) * 4)
	local h01 = buffer.readf32(hData, (pr1 * nx + c0) * 4)
	local h11 = buffer.readf32(hData, (pr1 * nx + c1) * 4)
	local hh = if u >= v then h00 + u * (h10 - h00) + v * (h11 - h10) else h00 + v * (h01 - h00) + u * (h11 - h01)
	return hh + extra
end

local MAX_SPRUCES_PER_CHUNK = 48 -- 48 * 348 = 16,704 tris (< 20,000 EditableMesh cap)

local function buildSpruceBatch(parent, batch, first, last, items)
	local g = getSpruceGeometry()
	local vCount, tCount = g.vCount, g.tCount
	local vx, vy, vz, vCol, colors = g.vx, g.vy, g.vz, g.vCol, g.colors
	local ta, tb, tc = g.ta, g.tb, g.tc

	-- Compute exact world AABB center across all vertices in this batch so
	-- local (0,0,0) matches the MeshPart AABB center when scaled about eye.
	local minX, minY, minZ = math.huge, math.huge, math.huge
	local maxX, maxY, maxZ = -math.huge, -math.huge, -math.huge
	local count = last - first + 1
	local totalVerts = count * vCount
	local wx = table.create(totalVerts)
	local wy = table.create(totalVerts)
	local wz = table.create(totalVerts)
	local idx = 0
	for b = first, last do
		local t = batch[b]
		local tx, ty, tz = t.x, t.y, t.z
		local sx, sy, sz = t.sx, t.sy, t.sz
		local cy, sny = math.cos(t.yaw), math.sin(t.yaw)
		for i = 1, vCount do
			local lx = vx[i] * sx
			local ly = vy[i] * sy
			local lz = vz[i] * sz
			local px = tx + lx * cy + lz * sny
			local py = ty + ly
			local pz = tz - lx * sny + lz * cy
			idx += 1
			wx[idx], wy[idx], wz[idx] = px, py, pz
			if px < minX then minX = px end
			if px > maxX then maxX = px end
			if py < minY then minY = py end
			if py > maxY then maxY = py end
			if pz < minZ then minZ = pz end
			if pz > maxZ then maxZ = pz end
		end
	end
	local ox, oy, oz = (minX + maxX) * 0.5, (minY + maxY) * 0.5, (minZ + maxZ) * 0.5

	local mesh = Mesh.editable()
	local colorIds = table.create(#colors)
	for i = 1, #colors do
		colorIds[i] = mesh:AddColor(colors[i], 1)
	end
	local vertColorIds = table.create(vCount)
	for i = 1, vCount do
		vertColorIds[i] = colorIds[vCol[i]]
	end
	local vids = table.create(vCount)
	local paint = table.create(3)
	idx = 0
	for _ = first, last do
		for i = 1, vCount do
			idx += 1
			vids[i] = mesh:AddVertex(Vector3.new(wx[idx] - ox, wy[idx] - oy, wz[idx] - oz))
		end
		for i = 1, tCount do
			local a, b, c = ta[i], tb[i], tc[i]
			local f = mesh:AddTriangle(vids[a], vids[b], vids[c])
			paint[1], paint[2], paint[3] = vertColorIds[a], vertColorIds[b], vertColorIds[c]
			mesh:SetFaceColors(f, paint)
		end
	end
	local part = Mesh.part(mesh, "Spruces", true)
	local pos = Vector3.new(ox, oy, oz)
	part.CFrame = CFrame.new(pos)
	part.Parent = parent
	if items then
		table.insert(items, {
			part = part, pos = pos, rot = CFrame.identity,
			size = part.Size, scaledPos = pos,
		})
	end
end

function Forest.add(course, parent, x0, z0, span, items, streaming, checkAlive)
	if x0 >= -170 then return true end
	local hf = course.hf
	local hData = hf.h.data
	local xLo = hf.x0
	local step = Forest.step
	local x1, z1 = x0 + span, z0 + span
	local spruces = {}
	local started = os.clock()

	for sector = math.floor(z0 / step), math.floor(z1 / step) do
		local rows = sites[sector % 100]
		if not rows then continue end
		local sectorZ = sector * step
		local sectorTurn = math.floor(sector / 100)
		for _, site in rows do
			local z = sectorZ + site.z
			if z < z0 or z >= z1 or site.x < x0 or site.x >= x1 then continue end
			local yaw = site.theta + (sectorTurn - site.turn) * 2.39996
			local h = fastHeightAt(hf, hData, site.x, z) + math.min(0, site.x - xLo) * 0.035
			local y = h - site.bury - 1.7
			if site.rim then
				table.insert(spruces, { x = site.x, y = y, z = z, yaw = yaw, sx = site.sx, sy = site.sy, sz = site.sz })
			else
				if streaming and os.clock() - started > 0.0012 then
					task.wait()
					started = os.clock()
					if checkAlive and not checkAlive() then return false end
				end
				local cf = CFrame.new(site.x, y, z) * CFrame.Angles(0, yaw, 0)
				local placed = Mesh.place(site.name, parent, cf, site.scale)
				if items then
					for _, part in placed do
						local pcf = part.CFrame
						local pos = pcf.Position
						table.insert(items, {
							part = part, pos = pos, rot = pcf - pos,
							size = part.Size, scaledPos = pos,
						})
					end
				end
			end
		end
	end

	local nSpruces = #spruces
	if nSpruces > 0 then
		local first = 1
		while first <= nSpruces do
			if streaming and os.clock() - started > 0.0012 then
				task.wait()
				started = os.clock()
				if checkAlive and not checkAlive() then return false end
			end
			local last = math.min(nSpruces, first + MAX_SPRUCES_PER_CHUNK - 1)
			buildSpruceBatch(parent, spruces, first, last, items)
			first = last + 1
		end
	end
	return true
end

return Forest
