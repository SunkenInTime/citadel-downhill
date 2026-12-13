-- Contact and cast shadow are separate. The first stays under the wheelbase
-- and lifts on takeoff. The second projects the articulated pose along the sun.
local Units = require(script.Parent.Units)
local Mesh = require(script.Parent.Mesh)
local sun = Vector3.new(unpack(require(game:GetService("ReplicatedStorage").Engine.config.look).SUN_DIR))
local textures = {}
local Shadow = {}
Shadow.__index = Shadow

local treadSteps = require(script.Parent.TyreTrail).steps
local palette = require(game.ReplicatedStorage.Engine.config.look).MEADOW
local function softDisc(pigment)
	if textures[pigment] then return textures[pigment] end
	local n = 64
	local image = assert(game:GetService("AssetService"):CreateEditableImage({ Size = Vector2.new(n, n) }))
	local pixels = buffer.create(4 * n * n)
	for y = 0, n - 1 do
		for x = 0, n - 1 do
			local r2 = (2 * (x + 0.5) / n - 1) ^ 2 + (2 * (y + 0.5) / n - 1) ^ 2
			local k = math.clamp(1 - r2, 0, 1)
			local a = math.floor(242 * k * k * (3 - 2 * k))
			buffer.writeu32(pixels, (y * n + x) * 4, pigment + a * 16777216)
		end
	end
	image:WritePixelsBuffer(Vector2.zero, image.Size, pixels)
	textures[pigment] = Mesh.freeze(image)
	return textures[pigment]
end

local function decals(count, parent, shade, pigment)
	local m = Mesh.editable()
	local uv = {
		m:AddUV(Vector2.new(0, 0)),
		m:AddUV(Vector2.new(1, 0)),
		m:AddUV(Vector2.new(1, 1)),
		m:AddUV(Vector2.new(0, 1)),
	}
	local verts = {}
	for j = 1, count do
		local a, b = m:AddVertex(Vector3.new(-4, 0, -3)), m:AddVertex(Vector3.new(2, 0, -3))
		local c, d = m:AddVertex(Vector3.new(2, 1, 2)), m:AddVertex(Vector3.new(-4, 1, 2))
		m:SetFaceUVs(m:AddTriangle(a, b, c), { uv[1], uv[2], uv[3] })
		m:SetFaceUVs(m:AddTriangle(a, c, d), { uv[1], uv[3], uv[4] })
		verts[j] = { a, b, c, d }
	end
	local part, packed = Mesh.animated(m, "Shadow")
	part.TextureContent, part.Color, part.Parent = softDisc(pigment), shade, parent
	return { m = packed, part = part, ids = verts }
end

function Shadow.new(parent, practice)
	return setmetatable({
		cast = decals(
			8,
			parent,
			if practice then Color3.fromHex("436399") else Color3.fromHex("101A28"),
			if practice then 0x84391a else 0x633517
		),
		base = decals(
			if practice then 1 else 1 + treadSteps,
			parent,
			if practice then Color3.fromHex("24355B") else Color3.fromHex("071A16"),
			if practice then 0x84391a else 0x12340C
		),
		practice = practice,
	}, Shadow)
end

local function disc(batch, index, center, length, width)
	local v, m = batch.ids[index], batch.m
	m:SetPosition(v[1], center - length - width)
	m:SetPosition(v[2], center + length - width)
	m:SetPosition(v[3], center + length + width)
	m:SetPosition(v[4], center - length + width)
end

-- The soft depression lies inside the stems. The rear tyre itself
-- follows the intermittent, darker centre line of the web trail.
local function track(self, meadow, ground)
	local marks = meadow.tyre.marks
	for i = 1, treadSteps do
		local mark = marks[i]
		if mark then
			local age = (meadow.t - mark.time) / palette.trailRecover
			local fade = math.clamp(math.min(1, mark.power * 1.6) - age, 0, 1) * (1 - (i / treadSteps) ^ 3)
			local width = (palette.trailCore + mark.bite * palette.trailRag * 0.42) * fade
			disc(
				self.base,
				i + 1,
				mark.center - ground.Position + Vector3.yAxis * (0.12 + mark.bite * 0.04),
				mark.back * 0.505,
				mark.across * width
			)
		else
			disc(self.base, i + 1, Vector3.zero, Vector3.zero, Vector3.zero)
		end
	end
end

function Shadow:update(course, rider, s, meadow)
	local x, z = s.x, s.z
	local h = course:heightAt(x, z, s.y + 0.35)
	local height = math.clamp(s.y - h, 0, 12)
	local cast, base = self.cast, self.base
	local grounded = s.air < 0.5 and s.wallRoll < 0.5
	base.part.Transparency = if self.practice then (if grounded then 0.6 else 1) else 0.36
	cast.part.Transparency = math.clamp((if self.practice then 0.785 else 0.72) + 0.024 * height, 0, 1)
	if height >= 12 or math.abs(h - s.y) > 17 then
		base.part.Transparency = 1
		return
	end
	local origin = Vector3.new(x, h, z)
	local right = Vector3.new(1, course:heightAt(x + 0.5, z, h + 0.5) - course:heightAt(x - 0.5, z, h + 0.5), 0)
	local back = Vector3.new(0, course:heightAt(x, z + 0.5, h + 0.5) - course:heightAt(x, z - 0.5, h + 0.5), 1)
	if math.abs(right.Y) > 1 then right = Vector3.xAxis end
	if math.abs(back.Y) > 1 then back = Vector3.zAxis end
	local n = back:Cross(right).Unit
	local ground = CFrame.new(origin + n * (if self.practice then 0.046 else 0.175))
	local placement = Units.frame(ground)
	cast.part.CFrame, base.part.CFrame = placement, placement
	local sn, cs = math.sin(s.heading), math.cos(s.heading)
	local along, across = back * cs + right * sn, right * cs - back * sn
	if grounded then
		disc(base, 1, Vector3.zero, along * 1.06, across * 0.28)
	else
		disc(base, 1, Vector3.zero, Vector3.zero, Vector3.zero)
	end
	if meadow then track(self, meadow, ground) end
	local light = sun / math.max(0.26, sun:Dot(n))
	local function project(p)
		local rel = p - origin
		local v = rel - light * rel:Dot(n)
		return right * v.X + back * v.Z
	end
	local function span(i, a, b, r)
		local delta = b - a
		local axis = if delta.Magnitude < 0.0001 then right.Unit else delta.Unit
		local radius = r + height * 0.038
		disc(cast, i, (a + b) / 2, delta / 2 + axis * radius, axis:Cross(n) * radius)
	end
	local root, rig = rider.root, rider.rig
	local rear = project(root * Vector3.new(0, 0, 0.52))
	local front = project(root * Vector3.new(0, 0, -0.52))
	local hips = project(root * rig.Pelvis * Vector3.new(0, 1.04, 0.22))
	local head = project(root * rig.Head * Vector3.new(0, 1.64, -0.18))
	local bars = project(root * rig.ForkGroup * Vector3.new(0, 1.02, -0.43))
	local crank = project(root * rig.CrankGroup * Vector3.new(0, 0.28, 0.06))
	span(1, rear, project(root * Vector3.new(0, 0.64, 0.52)), 0.22)
	span(2, front, project(root * Vector3.new(0, 0.64, -0.52)), 0.22)
	span(3, crank, bars, 0.18)
	span(4, crank, hips, 0.24)
	span(5, hips, head, 0.34)
	span(6, head, head, 0.265)
	span(7, head, bars, 0.22)
	span(8, rear, front, 0.135)
end

function Shadow:destroy()
	for _, batch in { self.cast, self.base } do
		batch.part:Destroy()
		batch.m:Destroy()
	end
end

return Shadow
