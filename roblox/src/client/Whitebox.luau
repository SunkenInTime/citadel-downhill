-- The same Blocks.box / kicker / terrainPaint / surfaceMeshes as the web
-- sandbox. Only the final triangle submission and prop transforms live here.
local Units = require(script.Parent.Units)
local E = game:GetService("ReplicatedStorage").Engine
local geometry = require(E.render.Whitebox)
local items = require(E.world.course.parkItems)
local Mesh = require(script.Parent.Mesh)
local YardShade = require(script.Parent.YardShade)
local MovingShade = require(script.Parent.MovingShade)
local Whitebox = {}
Whitebox.__index = Whitebox

local sun = Vector3.new(0.79, 0.47, 0.39)
local function vector(p) return Vector3.new(p[1], p[2], p[3]) end
local function buildPart(faces, origin)
	local m = Mesh.editable()
	local palette = {}
	local paint = table.create(3)
	local function tri(a, b, c) m:SetFaceColors(m:AddTriangle(a, b, c), paint) end
	for _, face in faces do
		local a, b, c, d =
			vector(face[2]) - origin, vector(face[3]) - origin, vector(face[4]) - origin, vector(face[5]) - origin
		local norm = (b - a):Cross(c - a)
		if norm.Magnitude < 0.00001 then norm = (c - a):Cross(d - a) end
		if norm.Magnitude < 0.00001 then continue end
		local n = if norm.Y < -0.5 * norm.Magnitude then -norm.Unit else norm.Unit
		local light = math.clamp(0.65 + 0.32 * n:Dot(sun) + 0.2 * n.Y, 0.25, 1)
		local hex = face[1]
		local index = hex * 100 + math.floor(light * 98)
		if not palette[index] then
			local color = Color3.fromRGB(bit32.rshift(hex, 16), bit32.extract(hex, 8, 8), bit32.band(hex, 255))
			local k = math.sqrt(light)
			palette[index] = m:AddColor(Color3.new(color.R * k ^ 1.3, color.G * k ^ 1.1, color.B * k ^ 0.69), 1)
		end
		local col = palette[index]
		paint[1], paint[2], paint[3] = col, col, col
		local v1, v2, v3, v4 = m:AddVertex(a), m:AddVertex(b), m:AddVertex(c), m:AddVertex(d)
		if (b - a):Cross(c - a).Magnitude > 0.000001 then tri(v1, v2, v3) end
		if (c - a):Cross(d - a).Magnitude > 0.000001 then tri(v1, v3, v4) end
	end
	local part = Mesh.part(m, "Practice", true)
	part.CFrame = CFrame.new(origin * Units.studs)
	return part
end

local function bucket(batches, face)
	local z = math.floor(face[2][3] / 100) * 100 + 50
	local list = batches[z]
	if not list then
		list = {}
		batches[z] = list
	end
	local batch = list[#list]
	if not batch or #batch >= 8000 then
		batch = {}
		table.insert(list, batch)
	end
	table.insert(batch, face)
end

local function mover(node, parent)
	-- Ice conforms to the ground and already uses world coordinates.
	local dynamic = node.position.z ~= 0 or node.position.x ~= 0
	local origin = if dynamic then Vector3.zero else vector(node.faces[1][2])
	local part = buildPart(node.faces, origin)
	local shadow = if dynamic then MovingShade.boards(node.faces) else nil
	node.faces = nil
	part.Parent = parent
	if dynamic then return { node = node, part = part, size = part.Size, shadow = shadow } end
end

local function prop(name, parent) return Mesh.place("prop_" .. name, parent, CFrame.identity) end

function Whitebox.new(parent, course, spots, overhead)
	local parts = geometry:build(course, spots, overhead)
	local self = setmetatable(
		{ parent = parent, course = course, props = {}, movers = {}, geometry = parts, batches = {}, shown = {} },
		Whitebox
	)
	self.shades = if overhead then {} else YardShade.bake(course, parts.statics)
	for _, b in parts.statics do
		for _, face in b.faces do
			bucket(self.batches, face)
		end
	end
	parts.statics = nil
	for _, b in parts.movers do
		local motion = mover(b, parent)
		if motion then table.insert(self.movers, motion) end
	end
	for _, item in items:parkItems(course) do
		local model = { item = item, main = prop(item.kind, parent), pitch = 0 }
		if item.kind == "shutter" then
			model.high, model.frame = prop("raised", parent), prop("frame", parent)
			model.pivot = CFrame.new(item.x, course.hf:heightAt(item.x, item.z), item.z)
			Mesh.move("prop_frame", model.frame, model.pivot)
		elseif item.kind == "boost" or item.kind == "spring" then
			local h = course.hf
			model.pitch = -math.atan((h:heightAt(item.x, item.z + 2) - h:heightAt(item.x, item.z - 2)) / 4)
		end
		table.insert(self.props, model)
	end
	if not overhead then self.moving = MovingShade.new(self) end
	return self
end

function Whitebox:load(z)
	if self.busy then return end
	self.busy = true
	for center, batches in self.batches do
		if math.abs(center - z) > 255 then continue end
		for _, faces in batches do
			local origin = Vector3.new(-30, faces[1][2][2], center)
			local part = buildPart(faces, origin)
			if not self.parent.Parent then
				part:Destroy()
				return
			end
			part.Parent = self.parent
		end
		self.batches[center] = nil
	end
	YardShade.load(self, z)
	self.busy = false
end

function Whitebox:update(t, z)
	if not self.last or math.abs(z - self.last) > 30 then
		if not self.busy then
			self.last = z
			task.spawn(self.load, self, z)
		end
	end
	self.geometry:animate(t)
	local shadows = self.moving
	for _, m in self.movers do
		local node = m.node
		local pos, scale = node.position, node.scale
		local on = node.visible and math.abs(pos.z - z) < 150
		m.part.Transparency = if on then 0 else 1
		if on then
			local cf = CFrame.new(pos.x, pos.y, pos.z) * CFrame.Angles(node.rotation.x, 0, 0)
			local size = Vector3.new(math.max(0.001, scale.x), scale.y, scale.z)
			m.part.CFrame = Units.frame(cf)
			m.part.Size = m.size * size
			if shadows then shadows:pose(m.shadow, cf, size) end
		elseif shadows then
			shadows:pose(m.shadow, nil)
		end
	end
	for _, m in self.props do
		local i = m.item
		local on = math.abs(z - i.z) < 125
		if m.frame then
			m.frame[1].Transparency = if on then 0 else 1
			if shadows then shadows:pose(m.stand, if on then m.pivot else nil) end
		end
		if not on then
			if shadows then shadows:pose(m.shadow, nil) end
			m.main[1].Transparency = 1
			if m.high then m.high[1].Transparency = 1 end
			continue
		end
		local x = i.x + items:offset(i, t)
		local lift = items:lift(i, t)
		local high = m.high and (if i.bar then i.bar.high else lift >= 0.94)
		local angle = m.pitch
		local age = if i.hit < 0 then -1 else t - i.hit
		if age >= 0 then
			if i.kind == "spring" then
				lift += math.max(0, 1 - age * 4) * math.sin(math.min(1, age * 4) * math.pi) * 0.8
			elseif
				not i.success and (
					i.kind == "hurdle"
					or i.kind == "duck"
					or i.kind == "sweep"
					or i.kind == "shutter"
				)
			then
				angle = -math.min(1.55, age * 10)
			end
		end
		local y = self.course.hf:heightAt(x, i.z) + lift
		local cf = CFrame.new(x, y, i.z) * CFrame.Angles(angle, 0, 0)
		m.main[1].Transparency = if high then 1 else 0
		if m.high then m.high[1].Transparency = if high then 0 else 1 end
		Mesh.move(if high then "prop_raised" else "prop_" .. i.kind, if high then m.high else m.main, cf)
		if shadows then shadows:pose(m.shadow, cf) end
	end
end

return Whitebox
