-- Contact and cast shadow are separate. The first stays under the wheelbase
-- and lifts on takeoff. The second projects the articulated pose along the sun.
local Units = require(script.Parent.Units)
local Mesh = require(script.Parent.Mesh)
local Silhouette = require(script.Parent.Silhouette)
local textures = {}
local Shadow = {}
Shadow.__index = Shadow

local treadSteps = require(script.Parent.TyreTrail).steps
local palette = require(game.ReplicatedStorage.Engine.config.look).MEADOW
local function contactMaterial(practice)
	local tint = if practice then Color3.fromHex("24355B") else Color3.fromHex("071A16")
	local pigment = if practice then 0x84391a else 0x12340C
	if textures[pigment] then
		return tint, textures[pigment]
	end
	local n = 64
	local image = Mesh.image("Tyre contact", Vector2.new(n, n))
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
	return tint, textures[pigment]
end

local function decals(count, parent, practice)
	local m = Mesh.editable()
	local uv = {
		m:AddUV(Vector2.new(0, 0)),
		m:AddUV(Vector2.new(1, 0)),
		m:AddUV(Vector2.new(1, 1)),
		m:AddUV(Vector2.new(0, 1)),
	}
	local verts, colors = {}, {}
	for j = 1, count do
		local a, b = m:AddVertex(Vector3.new(-4, 0, -3)), m:AddVertex(Vector3.new(2, 0, -3))
		local c, d = m:AddVertex(Vector3.new(2, 1, 2)), m:AddVertex(Vector3.new(-4, 1, 2))
		local tint = m:AddColor(Color3.new(1, 1, 1), if j > 3 then 0.48 else 1)
		colors[j] = tint
		local first, second = m:AddTriangle(a, b, c), m:AddTriangle(a, c, d)
		m:SetFaceUVs(first, { uv[1], uv[2], uv[3] })
		m:SetFaceUVs(second, { uv[1], uv[3], uv[4] })
		m:SetFaceColors(first, { tint, tint, tint })
		m:SetFaceColors(second, { tint, tint, tint })
		verts[j] = { a, b, c, d }
	end
	local part, packed = Mesh.animated(m, "Shadow")
	part.Material = Enum.Material.Plastic
	part.Color, part.TextureContent = contactMaterial(practice)
	part.Parent = parent
	return { m = packed, part = part, ids = verts, colors = colors }
end

Shadow.occlusion = Silhouette.occlusion

function Shadow.new(parent, practice, slot)
	local self = setmetatable({
		cast = Silhouette.new(parent, practice, slot or 0),
		base = decals(if practice or slot then 3 else 3 + treadSteps, parent, practice),
		practice = practice,
		hit = {},
	}, Shadow)
	return self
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
				i + 3,
				mark.center - ground + Vector3.yAxis * (0.12 + mark.bite * 0.04),
				mark.back * 0.505,
				mark.across * (width * 0.87)
			)
		else
			disc(self.base, i + 3, Vector3.zero, Vector3.zero, Vector3.zero)
		end
	end
end

local wheels = {
	RearWheel = { 2, Vector3.new(unpack(Mesh.nodes.RearWheel.offset)) },
	FrontWheel = { 3, Vector3.new(unpack(Mesh.nodes.FrontWheel.offset)) },
}

-- Only a tyre near its own contact point should darken the ground. The
-- fork turns, the bike leans and a manual lifts just the front wheel.
local function contact(batch, rider, course, ground, n, lift)
	for name, wheel in wheels do
		local cf = rider.root * rider.rig[name]
		local hub = cf * wheel[2]
		local axis = cf.RightVector
		local forward = axis:Cross(n)
		if forward.Magnitude < 0.08 then
			disc(batch, wheel[1], Vector3.zero, Vector3.zero, Vector3.zero)
			continue
		end
		forward = forward.Unit
		local rim = hub - forward:Cross(axis) * 0.35
		local floor = course:heightAt(rim.X, rim.Z, rim.Y + 0.25)
		local proximity = 1 - math.clamp((math.abs(rim.Y - floor) - 0.035) / 0.27, 0, 1)
		local p = Vector3.new(rim.X, floor + lift, rim.Z) - ground
		disc(batch, wheel[1], p, forward * 0.244, n:Cross(forward) * 0.102)
		batch.m:SetColorAlpha(batch.colors[wheel[1]], proximity * 0.96)
	end
end

function Shadow:update(course, rider, s, meadow, visibility, repaint)
	visibility = visibility or 1
	local x, z = s.x, s.z
	local hit = self.hit
	course:groundAt(x, z, s.y + 0.35, hit)
	local height = math.max(s.y - hit.h, 0)
	local cast, base = self.cast, self.base
	local grounded = s.air < 0.5 and s.wallRoll < 0.5 and height < 0.45
	base.part.Transparency = if grounded or meadow then 1 - visibility * 0.66 else 1
	local origin = Vector3.new(x, hit.h, z)
	local n = Vector3.new(hit.nx, hit.ny, hit.nz)
	local lift = if self.practice then 0.06 elseif hit.stone then 0.068 else 0.146
	local ground = origin + Vector3.yAxis * lift
	base.part.CFrame = CFrame.new(ground * Units.studs)
	if grounded then
		local along = Vector3.new(math.sin(s.heading), 0, math.cos(s.heading))
		local across = n:Cross(along).Unit
		disc(base, 1, Vector3.zero, across:Cross(n) * 0.95, across * 0.32)
		base.m:SetColorAlpha(base.colors[1], if self.practice then 0.38 else palette.contactRider)
		contact(base, rider, course, ground, n, lift)
	else
		for i = 1, 3 do
			disc(base, i, Vector3.zero, Vector3.zero, Vector3.zero)
		end
	end
	if meadow then
		track(self, meadow, ground)
	end
	cast:update(rider, course, origin, hit, height, visibility, repaint ~= false)
end

-- Visitors use the same two receiving surfaces and wheel contacts. Keep
-- the moving projection aligned with the interpolated bike every frame,
-- repainting its silhouette as new network poses arrive.
function Shadow:visitor(course, practice, rider, pose, gap, now, reset)
	if self.practice ~= practice then
		self.practice, self.cast.practice = practice, practice
		self.cast.mask:palette(practice)
		self.base.part.Color, self.base.part.TextureContent = contactMaterial(practice)
		reset = true
	end
	local visibility = math.clamp((78 - gap) / 25, 0, 1)
	if visibility == 0 then
		self.base.part.Transparency, self.cast.part.Transparency = 1, 1
		self.nextPaint = nil
		return
	end
	local repaint = reset or not self.nextPaint or now >= self.nextPaint
	if repaint then
		self.nextPaint = now + (if gap > 32 then 0.12 else 1 / 22)
	end
	self:update(course, rider, pose, nil, visibility, repaint)
end

function Shadow:destroy()
	for _, batch in { self.cast, self.base } do
		batch.part:Destroy()
		batch.m:Destroy()
	end
end

return Shadow
