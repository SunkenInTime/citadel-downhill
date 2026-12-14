--!optimize 2
-- Heights, colour and meadow UVs change as a tile moves down the valley.
-- The triangulation doesn't. Keep one packed working mesh per regular
-- grid, and give each mounted tile its own immutable snapshot.
local Mesh = require(script.Parent.Mesh)
local Grid = {}
local cache = {}

-- The practice grid has straight edges. The downhill tiles have skirts.
-- Keeping both sets of working meshes leaves too little room to stream
-- an arch after leaving practice. Placed tiles already own frozen copies.
function Grid.clear()
	for _, grid in cache do
		grid.key = nil
		if grid.mesh and not grid.busy then
			Mesh.release(grid.mesh)
			grid.mesh = nil
		end
	end
	table.clear(cache)
end

local function topology(grid, triangle)
	local w, rows = grid.width, grid.rows
	-- This diagonal is part of the physics surface (Heightfield.sample).
	for j = 1, rows - 1 do
		for v = j * w + 2, j * w + w do
			triangle(v - w - 1, v - w, v)
			triangle(v - w - 1, v, v - 1)
		end
	end
	if grid.skirt then
		local v = rows * w
		for _, edge in grid.skirt do
			local previous
			for _, top in edge do
				v += 1
				if previous then
					triangle(previous, top, v)
					triangle(previous, v, v - 1)
				end
				previous = top
			end
		end
	end
end

local function connect(grid, ids, attr)
	local tris = {}
	local function triangle(a, b, c) table.insert(tris, { ids[a], ids[b], ids[c] }) end
	if grid.indices then
		local list = grid.indices
		for j = 1, #list, 3 do
			triangle(list[j], list[j + 1], list[j + 2])
		end
	else
		tris = table.create(2 * (grid.width - 1) * (grid.rows - 1))
		topology(grid, triangle)
	end
	if attr then
		return grid.mesh:BatchAdd(attr, tris)
	end
	grid.mesh:BatchSetFaceAttributes(grid.faces, tris)
end

local function snapshot(grid, positions, colours, uv, reuse)
	local m = grid.mesh
	if not m then
		m = Mesh.editable()
		grid.mesh = m
		grid.verts = m:BatchAdd(Enum.MeshAttribute.Vertex, positions)
		grid.colors = m:BatchAdd(Enum.MeshAttribute.Color, colours, table.create(#colours, 1))
		grid.texels = m:BatchAdd(Enum.MeshAttribute.UV, uv)
		grid.faces = connect(grid, grid.verts, Enum.MeshAttribute.Face)
		connect(grid, grid.colors)
		connect(grid, grid.texels)
		grid.faces = nil
		-- Pack from the live editor. Round-tripping through the frozen
		-- snapshot here would renumber the vertices along the edges.
		if reuse then
			grid.mesh = nil
			m = Mesh.fixed(m, "Ground")
			grid.mesh = m
		end
	else
		m:BatchSetValues(grid.verts, positions)
		m:BatchSetValues(grid.colors, colours)
		m:BatchSetValues(grid.texels, uv)
	end
	-- The lighting pass may ask for a second snapshot of the same
	-- non-square tile. Its first editor is released by freeze.
	if not reuse then grid.mesh = nil end
	local content = Mesh.freeze(m, reuse)
	-- A course switch can retire a grid during either async conversion.
	if reuse and not grid.key then
		Mesh.release(m)
		grid.mesh = nil
	end
	return content
end

function Grid.new(width, rows, skirt)
	-- The narrow columns next to a wall and the moving lip of Endless
	-- can have many different widths. Never retain those editors.
	local key = if width == rows then (if skirt then -width else width) else nil
	if key and cache[key] then
		return cache[key]
	end
	local grid = { width = width, rows = rows, key = key }
	if skirt then
		local north, south, west, east = {}, {}, {}, {}
		for i = 1, width do
			north[i], south[i] = i, (rows - 1) * width + i
		end
		for i = 1, rows do
			west[i], east[i] = (i - 1) * width + 1, i * width
		end
		grid.skirt = { north, south, west, east }
	end
	if key then
		cache[key] = grid
	end
	return grid
end

function Grid.part(grid, name, positions, colours, uv)
	-- Only the snapshot call yields with the grid in use. Release it
	-- before Studio prepares the part so another worker can fill it.
	while grid.busy do
		task.wait()
	end
	grid.busy = true
	local ok, content = pcall(snapshot, grid, positions, colours, uv, grid.key ~= nil)
	grid.busy = false
	if not ok then
		if grid.mesh then
			Mesh.release(grid.mesh)
		end
		grid.mesh = nil
		error(content)
	end
	return Mesh.fromContent(content, name, true)
end

-- Partition only a tile that crosses a material boundary. Each source
-- triangle goes to just one draw, using its original positions on both
-- sides of the seam. The common all-grass case keeps the packed editor.
function Grid.partition(grid, positions, colours, uv, weight, repeatSize)
	local function group() return { indices = {}, positions = {}, colours = {}, uv = {}, map = {} } end
	local first, second = group(), group()
	local function corner(g, i)
		local n = g.map[i]
		if not n then
			n = #g.positions + 1
			g.map[i] = n
			local p = positions[i]
			g.positions[n], g.colours[n] = p, colours[i]
			g.uv[n] = if g == first then uv[i] else Vector2.new(p.X / repeatSize, p.Z / repeatSize)
		end
		table.insert(g.indices, n)
	end
	topology(grid, function(a, b, c)
		local g = if (weight[a] or 0) + (weight[b] or 0) + (weight[c] or 0) >= 1.5 then second else first
		corner(g, a)
		corner(g, b)
		corner(g, c)
	end)
	local function draw(g, name)
		if #g.indices == 0 then
			return nil
		end
		return Grid.part(g, name, g.positions, g.colours, g.uv)
	end
	return draw(first, "Ground"), draw(second, "Causeway")
end

return Grid
