--!optimize 2
-- The web particle simulation writes two lists. One fixed-size mesh renders
-- them plus WindFx streaks. No parts are allocated while braking or grinding.
local Units = require(script.Parent.Units)
local Mesh = require(script.Parent.Mesh)
local E = game:GetService("ReplicatedStorage").Engine
local particles = require(E.render.objects.Particles).Particles
local new = require(E.lualib_bundle).__TS__New
local fx = require(E.config.look).FX
local Spray = {}
Spray.__index = Spray
local blades, dust, lines = 240, 96, 24

local function atlas()
	local a = assert(game:GetService("AssetService"):CreateEditableImage({ Size = Vector2.new(192, 64) }))
	local pixels = buffer.create(192 * 64 * 4)
	for y = 0, 63 do
		for x = 0, 191 do
			local u, v = (x % 64 + 0.5) / 32 - 1, (y + 0.5) / 32 - 1
			local k = if x < 64
				then math.clamp(6 * (1 - math.abs(u) - math.abs(v) * 0.75), 0, 1)
				elseif x < 128 then math.max(0, 1 - u * u - v * v) ^ 2
				else math.sin((u + 1) * math.pi * 0.5) ^ 2 * (1 - math.abs(v)) ^ 2
			buffer.writeu32(pixels, 4 * (y * 192 + x), 0xffffff + math.round(255 * k) * 16777216)
		end
	end
	a:WritePixelsBuffer(Vector2.zero, a.Size, pixels)
	return Mesh.freeze(a)
end

local colors = {}
local function paint(hex)
	if not colors[hex] then
		colors[hex] = Color3.fromRGB(bit32.rshift(hex, 16), bit32.extract(hex, 8, 8), bit32.band(hex, 255))
	end
	return colors[hex]
end

function Spray.new(parent)
	local m = Mesh.editable()
	local cells = {}
	local random = Random.new(471)
	for i = 1, blades + dust + lines do
		local kind = if i <= blades then 0 elseif i <= blades + dust then 1 else 2
		local u = kind / 3
		local id = m:AddColor(Color3.new(1, 1, 1), 0)
		local cell = { color = id }
		local st = {}
		for j, s in { { 0, 0 }, { 1, 0 }, { 1, 1 }, { 0, 1 } } do
			local x, y = s[1], s[2]
			cell[j] = m:AddVertex(Vector3.new(16 * x - 8, 8 * y - 4, (i % 2 - 0.5) * 36))
			st[j] = m:AddUV(Vector2.new(u + (0.01 + 0.98 * x) / 3, 0.01 + 0.98 * y))
		end
		local function face(a, b, c)
			local fid = m:AddTriangle(cell[a], cell[b], cell[c])
			m:SetFaceUVs(fid, { st[a], st[b], st[c] })
			m:SetFaceColors(fid, { id, id, id })
		end
		face(1, 2, 3)
		face(1, 3, 4)
		if kind == 2 then
			cell.seed, cell.offset, cell.angle =
				random:NextNumber(), random:NextNumber(), random:NextNumber() * math.pi * 2
		end
		cells[i] = cell
	end
	local part, packed = Mesh.animated(m, "Wheel spray")
	part.TextureContent, part.Parent = atlas(), parent
	part.Transparency = 1
	return setmetatable({
		system = new(particles, blades, dust),
		m = packed,
		part = part,
		cells = cells,
		alpha = 0,
		active = 0,
		counts = { 0, 0, 0 },
		trail = 0,
	}, Spray)
end

function Spray:clear()
	self.system:clear()
	self.alpha, self.active, self.trail = 0, 0, 0
end

local function draw(m, q, p, u, v, color, alpha)
	m:SetPosition(q[1], p - u - v)
	m:SetPosition(q[2], p + u - v)
	m:SetPosition(q[3], p + u + v)
	m:SetPosition(q[4], p - u + v)
	if q.tint ~= color then
		m:SetColor(q.color, color)
		q.tint = color
	end
	m:SetColorAlpha(q.color, math.clamp(alpha, 0, 1))
end

local function rail(self, s, snap, dt)
	if s.mode ~= "grind" and s.mode ~= "wall" then
		self.trail = 0
		return
	end
	local wall = s.mode == "wall"
	local scrape = math.clamp(s.railScrape, 0, 1)
	self.trail += dt * (14 + snap.speed * (if wall then 0.86 else 0.71 + scrape * 2))
	local count = math.floor(self.trail)
	if count < 1 then return end
	self.trail -= count
	local x, y, z = snap.x + 0.5 * math.sin(snap.heading), snap.y + 0.03, snap.z + 0.5 * math.cos(snap.heading)
	local back = math.max(0.12, snap.speed * 0.16)
	self.system:spray("dust", x, y, z, count, if wall then -1.6 else 0, 0.6, back, 0.62, 0.06)
	self.system:spray(
		if scrape > 0.46 then "ember" else "spark",
		x,
		y,
		z,
		count,
		if wall then -2.6 else 0,
		if wall then 0.5 else 1.32,
		back * 1.6 + 3,
		2.6,
		0.04
	)
end

function Spray:update(run, view, dt)
	if run.snap then self:clear() end
	local s, b = run.s, run.draw
	local active = run.mode ~= "park" and run.mode ~= "title"
	if active then rail(self, s, b, dt) end
	self.system:update(s, b, dt, active)
	local particlesNow = self.system.wisps
	local plumes = self.system.plumes
	local origin = Vector3.new(b.x, b.y, b.z)
	local velocity = Vector3.new(b.vx, b.vy, b.vz)
	local speed = velocity.Magnitude
	local fast = if active then math.clamp((speed - 24) / 10, 0, 1) else 0
	self.alpha += (fast * 0.075 - self.alpha) * math.min(1, dt * 3.6)
	local want = if self.alpha > 0.002 then 10 + fast * 10 + s.tier * 2 else 0
	self.active += (want - self.active) * math.min(1, dt * 3)
	local n = if self.alpha > 0.002 and speed > 0.5 then math.min(lines, math.ceil(self.active)) else 0
	local cells, m = self.cells, self.m
	for layer, total in { #particlesNow, #plumes, n } do
		local base = if layer == 1 then 0 elseif layer == 2 then blades else blades + dust
		for i = total + 1, self.counts[layer] do
			m:SetColorAlpha(cells[base + i].color, 0)
		end
		self.counts[layer] = total
	end
	if #particlesNow + #plumes + n == 0 then
		self.part.Transparency = 1
		return
	end
	self.part.CFrame = CFrame.new(origin * Units.studs)
	-- Below one byte of transparency, Roblox takes the opaque path and
	-- discards the per-vertex fade on unused quads.
	self.part.Transparency = 0.02
	local camera = view.CFrame
	for i, p in particlesNow do
		local t = p.life / p.max
		local v = Vector3.new(p.vx, p.vy, p.vz)
		local along = if p.streak >= 1 then 1 else p.streak * math.min(1, v.Magnitude / 7)
		local spin = CFrame.fromAxisAngle(Vector3.new(p.ax, p.ay, p.az), p.phase + p.life * p.spin)
		local axis = if v.Magnitude > 0.05 then spin.UpVector:Lerp(v.Unit, along) else spin.UpVector
		local across = axis:Cross(camera.LookVector)
		if across.Magnitude < 0.01 then
			across = camera.RightVector
		else
			across = across.Unit
		end
		local fade = math.clamp((1 - t) / 0.3, 0, 1)
		local len = p.len * (if p.streak >= 1 then 0.6 + v.Magnitude * 0.11 else 1) * (0.35 + fade * 0.65)
		local color = paint(p.color):Lerp(Color3.new(1, 1, 1), math.min(1, (p.glow - 1) * (1 - t * t) * 0.5))
		draw(
			m,
			cells[i],
			Vector3.new(p.x, p.y, p.z) - origin,
			across * p.wid * (0.3 + 0.7 * fade),
			axis * len,
			color,
			fade
		)
	end
	for i, p in plumes do
		local radius = p.size * (1 + p.life * p.grow)
		local t = p.life / p.max
		draw(
			m,
			cells[blades + i],
			Vector3.new(p.x, p.y, p.z) - origin,
			camera.RightVector * radius,
			camera.UpVector * (radius * 0.82),
			paint(p.color),
			p.alpha * math.min(1, t * 9) * (1 - t) ^ 1.4
		)
	end
	if n > 0 then
		local dir = velocity.Unit
		local right = dir:Cross(Vector3.yAxis)
		for i = 1, n do
			local q = cells[blades + dust + i]
			local phase = (run.t * (0.55 + 0.5 * q.seed) + q.offset) % 1
			local rad = 1.8 + q.seed * 3.4
			local pos = dir * (17 - 14 * phase)
				+ right * (rad * math.cos(q.angle))
				+ Vector3.yAxis * (0.5 + math.abs(math.sin(q.angle)) * 1.9)
			draw(
				m,
				q,
				pos,
				dir * (1.1 + speed * 0.04),
				Vector3.yAxis * 0.023,
				paint(fx.windLine),
				self.alpha * math.sin(math.pi * phase) ^ 1.5 * math.clamp(self.active + 1 - i, 0, 1)
			)
		end
	end
end

return Spray
