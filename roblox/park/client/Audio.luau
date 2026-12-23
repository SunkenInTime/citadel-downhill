-- Sound from the effects every Roblox client already has, filtered and layered. Nothing is downloaded.
-- Speed is meant to be the loudest thing: wind and tyres grow with it, rewards stay underneath.
local home = game:GetService("SoundService")
local Audio = {}
Audio.__index = Audio
local function wire(a, b) local w = Instance.new("Wire"); w.SourceInstance, w.TargetInstance, w.Parent = a, b, a end
local function smooth(a, b, x) local t = math.clamp((x - a) / (b - a), 0, 1) return t * t * (3 - 2 * t) end
function Audio.new()
	local out = Instance.new("AudioDeviceOutput")
	out.Parent = home
	local self = setmetatable({ out = out, combo = 0, comboT = 0, coinT = 0, gust = 0, turn = 0 }, Audio)
	local function loop(file, cutoff, speed)
		local p, f = Instance.new("AudioPlayer"), Instance.new("AudioFilter")
		p.Asset, p.Looping, p.Volume, p.PlaybackSpeed = "rbxasset://sounds/" .. file, true, 0, speed or 1
		f.FilterType, f.Frequency = Enum.AudioFilterType.Lowpass24dB, cutoff
		wire(p, f); wire(f, out)
		p.Parent, f.Parent = home, home
		p:Play()
		return { p = p, f = f }
	end
	-- The falling sound is wind. Sped up and muffled it is also a tyre: the footsteps loop gave itself away.
	self.wind, self.tyre, self.scrape = loop("action_falling.ogg", 1800), loop("action_falling.ogg", 260, 0.55), loop("action_falling.ogg", 5200, 2.4)
	self.pool = {}
	for i = 1, 8 do local p = Instance.new("AudioPlayer"); p.Parent = home; wire(p, out); self.pool[i] = p end
	return self
end
function Audio:play(file, volume, pitch)
	local p = table.remove(self.pool, 1)
	table.insert(self.pool, p)
	p:Stop()
	p.Asset, p.Volume, p.PlaybackSpeed, p.TimePosition = "rbxasset://sounds/" .. file, volume, pitch, 0
	p:Play()
end
--- `crank` is the drawn crank's angle, for a click on every downstroke.
function Audio:update(s, dt, crank)
	local air, speed = s.mode == "air", s.speed
	self.gust = math.max(0, self.gust - dt / 0.5)
	local w, t, c = self.wind, self.tyre, self.scrape
	local function toward(p, to, tau) p.Volume += (to - p.Volume) * (1 - math.exp(-dt / tau)) end
	local rush = smooth(4, 34, speed)
	toward(w.p, rush * 0.5 * (if air then 1.25 else 1) + self.gust * 0.2, 0.12)
	w.p.PlaybackSpeed = 0.8 + rush * 0.55 + self.gust * 0.25
	w.f.Frequency = 800 + rush * 3400 + (if air then 500 else 0) + self.gust * 1800
	local down = s.mode == "ground"
	toward(t.p, if down then smooth(1, 27, speed) * 0.55 elseif s.mode == "grind" then 0.2 else 0, if down then 0.08 else 0.05)
	t.p.PlaybackSpeed, t.f.Frequency = 0.5 + rush * 0.7, 180 + rush * 420
	toward(c.p, if down then smooth(0.12, 0.44, math.abs(s.driftAngle or 0)) * 0.3 elseif s.mode == "grind" then 0.34 else 0, if down then 0.07 else 0.1)
	c.p.PlaybackSpeed = if s.mode == "grind" then 3.4 else 1.9 + rush
	-- Two clicks a turn, but only while the legs are pushing.
	if crank and down and s.pedaling and speed < 21 then
		local half = math.floor(crank / math.pi)
		if half ~= self.turn then self.turn = half; self:play("action_footsteps_plastic.mp3", 0.035, 3.4) end
	end
	self.comboT -= dt
	self.coinT -= dt
	if self.comboT < 0 then self.combo = 0 end
end
--- Coins in a row climb a pentatonic scale, quietly.
local steps = { 0, 2, 4, 7, 9, 12, 14 }
function Audio:coin()
	self.combo = math.min(self.combo + 1, #steps)
	self.comboT = 1.4
	if self.coinT > 0 then return end
	self.coinT = 0.075
	-- A long row settles to a tick under the wind instead of ringing the top note over and over.
	self:play("volume_slider.ogg", if self.combo < #steps then 0.1 else 0.055, 1.3 * 2 ^ (steps[self.combo] / 12))
end
function Audio:event(e, s)
	if e.type == "pop" then self:play("action_jump.mp3", 0.3, 1.15)
	elseif e.type == "bounce" then self:play("action_jump.mp3", 0.6, 0.62 + 0.05 * math.min(e.n or 1, 6))
	elseif e.type == "land" then
		-- As loud as the ground was hard.
		local hit = smooth(2, 15, e.impact or 0)
		if hit > 0.03 then self:play("action_jump_land.mp3", 0.1 + hit * 0.6, 1.1 - hit * 0.35) end
	elseif e.type == "latch" then self:play("action_footsteps_plastic.mp3", 0.4, 2.6)
	elseif e.type == "bail" then self:play("action_get_up.mp3", 0.6, 0.9)
	elseif e.type == "boost" or e.type == "driftBoost" then self.gust = 1; self:play("action_jump.mp3", 0.28, 1.7)
	elseif e.type == "trick" then self:play("volume_slider.ogg", 0.2, 1.1) end
end
-- ---- the egg run
--- Her voice: the falling wind and a splash, slowed until they are something large.
function Audio:roar(k)
	self:play("action_falling.ogg", 0.75 * k, 0.42)
	task.delay(0.05, function() self:play("impact_water.mp3", 0.65 * k, 0.36) end)
	task.delay(0.9, function() self:play("impact_water.mp3", 0.3 * k, 0.28) end)
end
function Audio:grab(quiet) self:play("action_footsteps_plastic.mp3", 0.4, 1.7); if quiet then self:chime(1) end end
function Audio:strap() self:play("action_footsteps_plastic.mp3", 0.5, 2.2); task.delay(0.09, function() self:play("action_footsteps_plastic.mp3", 0.4, 2.8) end) end
function Audio:crack(k) self:play("action_footsteps_plastic.mp3", k, 0.9 + math.random() * 0.3) end
--- Warmer sounds higher, so you can hear how good it is getting.
function Audio:warm(notches) self:play("volume_slider.ogg", 0.3, 1.1 * 2 ^ (notches / 12)); task.delay(0.07, function() self:play("volume_slider.ogg", 0.24, 1.1 * 2 ^ ((notches + 4) / 12)) end) end
function Audio:heart() for i = 0, 2 do task.delay(i * 0.6, function() self:play("action_jump_land.mp3", 0.35, 0.5) end) end end
function Audio:hatch(grade) self:crack(0.9); self:chime(grade + 1); if grade == 4 then task.delay(0.6, function() self:chime(4) end) end end
function Audio:sneeze() self:play("action_jump.mp3", 0.45, 2.1) end
--- Wingbeats, faster and louder as she closes. Nil when nobody is chasing.
function Audio:chase(her, dt)
	if not her or her.state ~= "chase" then self.beat = 0 return end
	local near = 1 - math.clamp(her.lead / 60, 0, 1)
	if her.snatch then near = 1 end
	self.beat = (self.beat or 0) - dt
	if self.beat <= 0 then
		self.beat = 1.25 - near * 0.8
		if near > 0.12 then self:play("action_jump_land.mp3", 0.06 + near * 0.42, 0.42 + near * 0.08) end
	end
end
function Audio:splash() self:play("impact_water.mp3", 0.7, 1) end
function Audio:chime(n) for i = 0, math.min(n, 4) do task.delay(i * 0.09, function() self:play("volume_slider.ogg", 0.32, 1.5 * 2 ^ (({ 0, 4, 7, 12, 16 })[i + 1] / 12)) end) end end
return Audio
