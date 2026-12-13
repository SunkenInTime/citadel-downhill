-- A small set of shared primitives for course markings and ride effects.
local Units = require(script.Parent.Units)
local Mesh = require(script.Parent.Mesh)
local Shapes = {}
local cache
local fx = require(game:GetService("ReplicatedStorage").Engine.config.look).FX
function Shapes.box(parent, name, cf, size, tint, cylinder)
	local part = Mesh.decorate(Instance.new("Part"))
	part.Name = name
	part.Color = tint
	if cylinder then part.Shape = Enum.PartType.Cylinder end
	part.Size = size * Units.studs
	part.CFrame = Units.frame(cf)
	part.Parent = parent
	return part
end

function Shapes.line(parent, name, a, b, w, h, tint)
	return Shapes.box(
		parent,
		name,
		CFrame.lookAt((a + b) / 2, b),
		Vector3.new(w, h, (a - b).Magnitude + 0.015),
		tint
	)
end

function Shapes.batch()
	local mesh = Mesh.editable()
	local colors, vertices = {}, {}
	local function vertex(point, color)
		local id = mesh:AddVertex(point)
		local paint = colors[color]
		if not paint then
			paint = mesh:AddColor(color, 1)
			colors[color] = paint
		end
		vertices[id] = paint
		return id
	end
	local function tri(a, b, c)
		mesh:SetFaceColors(mesh:AddTriangle(a, b, c), { vertices[a], vertices[b], vertices[c] })
	end
	local function quad(a, b, c, d)
		tri(a, b, c)
		tri(a, c, d)
	end
	local function finish(name) return Mesh.part(mesh, name, true) end
	return vertex, tri, quad, finish
end

local function ring()
	local vertex, _, quad, finish = Shapes.batch()
	local prev
	local tint = Color3.fromRGB(
		bit32.rshift(fx.windLine, 16),
		bit32.extract(fx.windLine, 8, 8),
		bit32.band(fx.windLine, 255)
	)
	for i = 0, 96 do
		local a = i * math.pi / 48
		local r = Vector3.new(math.cos(a), math.sin(a), 0)
		local row = {}
		for j = 0, 5 do
			local b = j * math.pi * 0.4
			row[j] =
				vertex(r * (1 + math.cos(b) * fx.ringTube) + Vector3.zAxis * (fx.ringTube * math.sin(b)), tint)
			if prev and j > 0 then quad(prev[j - 1], prev[j], row[j], row[j - 1]) end
		end
		prev = row
	end
	return finish("Wind")
end

function Shapes.ring(parent, r)
	cache = cache or ring()
	local part = cache:Clone()
	part.CFrame = CFrame.new(Vector3.new(r.x, r.y, r.z) * Units.studs)
	part.Size = part.MeshSize * Units.studs * r.r
	part.Transparency = 1
	part.Parent = parent
	return part
end

local function fade(edges, d)
	local t = math.clamp((d - edges[1]) / (edges[2] - edges[1]), 0, 1)
	return t * t * (3 - 2 * t)
end

function Shapes.wind(part, r, eye, time, passed)
	local distance = (part.Position / Units.studs - eye).Magnitude
	local k = if passed then 0 else fade(fx.ringFade, distance) * (1 - fade(fx.ringFar, distance))
	part.Transparency = 1 - fx.ringOpacity * k * 0.7
	if k > 0 then
		part.Size = part.MeshSize * Units.studs * (r.r * (1 + 0.03 * math.sin(time * 2 + r.index)))
		part.CFrame = CFrame.new(part.Position) * CFrame.Angles(0, 0, time * 0.3 + r.index)
	end
end
return Shapes
