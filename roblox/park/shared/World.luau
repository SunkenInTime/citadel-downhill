-- Builds the park out of plain parts from the same slabs, kickers and rails the tyres meet.
local Units = require(script.Parent.Units)
local S, C = Units.studs, Units.colors
local World = {}
local WHITE, DARK = Color3.fromRGB(245, 248, 255), Color3.fromRGB(40, 44, 60)

local function part(parent, size, cf, color, material, shape)
	local p = Instance.new("Part")
	p.Anchored, p.CanCollide, p.CanQuery, p.CanTouch = true, false, false, false
	p.TopSurface, p.BottomSurface = Enum.SurfaceType.Smooth, Enum.SurfaceType.Smooth
	p.Size, p.CFrame, p.Color, p.Material = size, cf, color, material or Enum.Material.SmoothPlastic
	if shape then p.Shape = shape end
	p.Parent = parent
	return p
end
local function rod(parent, a, b, width, color, material)
	local mid, len = (a + b) / 2, (b - a).Magnitude
	return part(parent, Vector3.new(len, width, width), CFrame.lookAt(mid, b) * CFrame.Angles(0, math.pi / 2, 0), color, material, Enum.PartType.Cylinder)
end
local function disc(parent, at, r, thick, color, material)
	return part(parent, Vector3.new(thick, r * 2, r * 2), CFrame.new(at) * CFrame.Angles(0, 0, math.pi / 2), color, material, Enum.PartType.Cylinder)
end

-- A box deck's top face passes through y0 with `slope` rise per metre forward.
local function topOf(d) return CFrame.new(Units.at(d.x, d.y0, d.z)) * CFrame.Angles(0, d.rotY, 0) * CFrame.Angles(math.atan(d.slope), 0, 0) end

local function slab(folder, s, all)
	local d, color = s.deck, C[s.line]
	if d.kind == "ramp" then
		-- The kicker's curve, in flat steps short enough that a wheel never shows the difference.
		local n, base = 12, CFrame.new(Units.at(d.x, d.y0, d.z)) * CFrame.Angles(0, d.rotY, 0)
		local function h(f) return d.slope * f + d.rampH * (f / d.len) ^ d.rampExp end
		for i = 0, n - 1 do
			local a, b = d.len * i / n, d.len * (i + 1) / n
			local rise, run = h(b) - h(a), b - a
			local cf = base * CFrame.new(Units.at(0, (h(a) + h(b)) / 2, -(a + b) / 2)) * CFrame.Angles(math.atan2(rise, run), 0, 0)
			local size = Vector3.new(d.halfW * 2, 0.35, math.sqrt(rise * rise + run * run) + 0.03) * S
			part(folder, size, cf * CFrame.new(0, -size.Y / 2, 0), if i % 2 == 0 then color else color:Lerp(WHITE, 0.55))
		end
		for _, side in { -1, 1 } do
			local tip = base * CFrame.new(Units.at(side * (d.halfW - 0.25), h(d.len) / 2 - 0.3, -d.len + 0.4))
			part(folder, Vector3.new(0.5, h(d.len), 0.5) * S, tip, WHITE)
		end
		return
	end
	local top, thick = topOf(d), 0.7 * S
	local long = 2 * d.len * math.sqrt(1 + d.slope * d.slope) * S
	local body = part(folder, Vector3.new(d.halfW * 2 * S, thick, long), top * CFrame.new(0, -thick / 2, 0), color)
	body.Name = s.line
	if s.line == "hub" then
		-- A bright border round a pale checkered floor, so the signs are what you look at.
		local n, tile = 8, Vector3.new(d.halfW * 2 - 3, 0, d.len * 2 - 3) * S / 8
		for i = 0, n - 1 do
			for j = 0, n - 1 do
				local at = top * CFrame.new((i - (n - 1) / 2) * tile.X, 0, (j - (n - 1) / 2) * tile.Z)
				part(folder, Vector3.new(tile.X, 0.06, tile.Z), at, if (i + j) % 2 == 0 then Color3.fromRGB(168, 180, 208) else Color3.fromRGB(132, 150, 190))
			end
		end
	end
	for _, side in { -1, 1 } do
		part(folder, Vector3.new(0.45 * S, 0.06, long), top * CFrame.new(side * (d.halfW - 0.22) * S, 0.02, 0), WHITE)
	end
	-- Chevrons down the middle point the way.
	if math.abs(d.slope) > 0.02 then
		local gap = 9 * S
		for z = -long / 2 + gap / 2, long / 2 - gap / 2, gap do
			for _, side in { -1, 1 } do
				local down = if d.slope < 0 then 1 else -1
				part(folder, Vector3.new(0.42 * S, 0.06, 1.7 * S), top * CFrame.new(side * 0.55 * S, 0.02, z) * CFrame.Angles(0, side * down * 0.85, 0), color:Lerp(WHITE, 0.5))
			end
		end
	end
	if not s.pillar or d.y0 < 3 then return end
	-- Legs, unless one would come down through somebody else's road.
	for _, f in (if d.len > 14 then { -0.7, 0.7 } else { 0 }) do
		local x, z = d.x - math.sin(d.rotY) * d.len * f, d.z - math.cos(d.rotY) * d.len * f
		local y = d.y0 + d.slope * d.len * f - 0.6
		local clear = true
		for _, o in all do
			local q = o.deck
			local dx, dz = x - q.x, z - q.z
			local lx, lf = dx * q.cos - dz * q.sin, -(dx * q.sin + dz * q.cos)
			if q ~= d and q.y0 < y and math.abs(lx) < q.halfW + 2 and math.abs(lf) < q.len + 2 then clear = false end
		end
		if clear then
			rod(folder, Units.at(x, 0, z), Units.at(x, y, z), 2.2 * S, WHITE)
			disc(folder, Units.at(x, 0.25, z), 2, 0.5 * S, color)
		end
	end
end

local function trampoline(folder, t, index)
	local model = Instance.new("Model")
	model.Name = "Trampoline"
	model:SetAttribute("Index", index)
	local color = C[t.line]
	disc(model, Units.at(t.x, t.y - 0.25, t.z), t.r, 0.5 * S, color)
	disc(model, Units.at(t.x, t.y - 0.2, t.z), t.r * 0.86, 0.46 * S, WHITE)
	local mat = disc(model, Units.at(t.x, t.y - 0.14, t.z), t.r * 0.8, 0.4 * S, DARK)
	mat.Name = "Mat"
	local star = disc(model, Units.at(t.x, t.y - 0.1, t.z), t.r * 0.3, 0.36 * S, color, Enum.Material.Neon)
	star.Name = "Star"
	if t.y > 3 then
		rod(model, Units.at(t.x, 0, t.z), Units.at(t.x, t.y - 0.5, t.z), 1.4 * S, WHITE)
	end
	model.Parent = folder
end

local function sign(folder, s)
	local base = CFrame.new(Units.at(s.x, s.y, s.z)) * CFrame.Angles(0, s.rotY, 0)
	local color, wide = C[s.line], 6.5
	for _, side in { -1, 1 } do
		part(folder, Vector3.new(0.6, 6.2, 0.6) * S, base * CFrame.new(Units.at(side * wide, 3.1, 0)), WHITE)
	end
	local board = part(folder, Vector3.new(wide * 2 + 1.4, 2.6, 0.7) * S, base * CFrame.new(Units.at(0, 6.4, 0)), color)
	for _, face in { Enum.NormalId.Back, Enum.NormalId.Front } do
		local gui = Instance.new("SurfaceGui")
		gui.Face, gui.CanvasSize, gui.LightInfluence = face, Vector2.new(720, 130), 0
		local label = Instance.new("TextLabel")
		label.Size, label.BackgroundTransparency = UDim2.fromScale(1, 1), 1
		label.Text, label.TextScaled, label.TextColor3 = s.text, true, WHITE
		label.FontFace = Font.fromEnum(Enum.Font.FredokaOne)
		local edge = Instance.new("UIStroke")
		edge.Thickness, edge.Color, edge.Parent = 5, DARK, label
		label.Parent = gui
		gui.Parent = board
	end
end

local function tree(folder, x, z, k)
	local h = 5 + k * 5
	rod(folder, Units.at(x, 0, z), Units.at(x, h, z), 1.1 * S, Color3.fromRGB(150, 98, 60), Enum.Material.Wood)
	for i = 0, 2 do
		local r = (3.4 - i * 0.9) * (0.8 + k * 0.4)
		local p = part(folder, Vector3.new(r, r * 0.85, r) * 2 * S, CFrame.new(Units.at(x, h + i * 2, z)) * CFrame.Angles(0, i, 0),
			Color3.fromRGB(60 + i * 22, 175 + i * 18, 75), Enum.Material.SmoothPlastic, Enum.PartType.Ball)
		p.Size = Vector3.one * r * 2 * S
	end
end

function World.build(park)
	local folder = Instance.new("Folder")
	folder.Name = "BikePark"
	for _, x in { -1, 1 } do
		for _, z in { 0, 1 } do
			part(folder, Vector3.new(230, 3, 260) * S, CFrame.new(Units.at(x * 115, -1.5, 40 - z * 260 - 130 + 60)), Color3.fromRGB(104, 200, 92), Enum.Material.Grass)
		end
	end
	for _, s in park.slabs do slab(folder, s, park.slabs) end
	for i, t in park.tramps do trampoline(folder, t, i) end
	for _, r in park.rails do
		local color = C[r.line]
		for i = 1, #r.pts - 1 do
			local a, b = r.pts[i], r.pts[i + 1]
			rod(folder, Units.at(a[1], a[2] - 0.22, a[3]), Units.at(b[1], b[2] - 0.22, b[3]), 0.44 * S, color:Lerp(WHITE, 0.25), Enum.Material.Neon)
			for _, k in { 0.08, 0.5, 0.92 } do
				local p = Units.at(a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k - 0.4, a[3] + (b[3] - a[3]) * k)
				local foot = if a[2] < 5 then (if r.line == "plaza" and a[2] > 2 then 3 * S else 0) else p.Y - 2 * S
				rod(folder, Vector3.new(p.X, foot, p.Z), p, 0.25 * S, WHITE)
			end
		end
	end
	for i, g in park.guards do
		local cf = CFrame.new(Units.at(g.x, g.y, g.z)) * CFrame.Angles(0, g.rotY, 0) * CFrame.Angles(math.atan(g.rise), 0, 0)
		part(folder, Vector3.new(0.3, 0.42, g.half * 2 + 0.05) * S, cf * CFrame.new(0, 0.74 * S, 0), if i % 2 == 0 then WHITE else Color3.fromRGB(255, 75, 75))
		part(folder, Vector3.new(0.2, 0.6, 0.2) * S, cf * CFrame.new(0, 0.28 * S, 0), WHITE)
	end
	for _, s in park.signs do sign(folder, s) end
	for _, l in park.lifts do
		disc(folder, Units.at(l.x, 0.1, l.z), l.r, 0.3 * S, C.hub, Enum.Material.Neon)
		local beam = rod(folder, Units.at(l.x, 0.2, l.z), Units.at(l.x, 60, l.z), l.r * 1.7 * S, C.hub, Enum.Material.ForceField)
		beam.Transparency, beam.CastShadow = 0.35, false
	end
	local rng, placed = Random.new(7), 0
	while placed < 90 do
		local x, z = rng:NextNumber(-215, 215), rng:NextNumber(-440, 80)
		local open = true
		for _, s in park.slabs do
			local d = s.deck
			local dx, dz = x - d.x, z - d.z
			local lx, lf = dx * d.cos - dz * d.sin, -(dx * d.sin + dz * d.cos)
			if math.abs(lx) < d.halfW + 9 and math.abs(lf) < d.len + 14 then open = false end
		end
		if open and not (z < -325 and math.abs(x) < 110) then
			tree(folder, x, z, rng:NextNumber())
		end
		placed += 1
	end
	return folder
end

return World
