-- Sound from the effects every Roblox client already has, pitched and layered. Nothing is downloaded.
local home = game:GetService("SoundService")
local Audio = {}
Audio.__index = Audio
local function wire(a, b) local w = Instance.new("Wire"); w.SourceInstance, w.TargetInstance, w.Parent = a, b, a end
function Audio.new()
	local out = Instance.new("AudioDeviceOutput")
	out.Parent = home
	local self = setmetatable({ out = out, combo = 0, comboT = 0, gaps = {} }, Audio)
	local function loop(file, cutoff)
		local p, f = Instance.new("AudioPlayer"), Instance.new("AudioFilter")
		p.Asset, p.Looping, p.Volume = "rbxasset://sounds/" .. file, true, 0
		f.FilterType, f.Frequency = Enum.AudioFilterType.Lowpass24dB, cutoff
		wire(p, f); wire(f, out)
		p.Parent, f.Parent = home, home
		p:Play()
		return { p = p, f = f }
	end
	self.wind, self.tyre = loop("action_falling.ogg", 1800), loop("action_footsteps_plastic.mp3", 900)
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
function Audio:update(s, dt)
	local fast, air = math.clamp((s.speed - 8) / 30, 0, 1), s.mode == "air"
	local w, t = self.wind, self.tyre
	local k = 1 - math.exp(-dt * 6)
	w.p.Volume += (fast * (if air then 0.5 else 0.3) - w.p.Volume) * k
	w.p.PlaybackSpeed, w.f.Frequency = 0.8 + fast * 0.7, 700 + fast * 3200
	local roll = if air or s.speed < 1 then 0 elseif s.mode == "grind" then 0.34 else 0.05 + fast * 0.1
	t.p.Volume += (roll - t.p.Volume) * k
	t.p.PlaybackSpeed, t.f.Frequency = if s.mode == "grind" then 3.2 else 1 + fast * 1.6, if s.mode == "grind" then 5200 else 500 + fast * 900
	self.comboT -= dt
	if self.comboT < 0 then self.combo = 0 end
end
--- Coins in a row climb a pentatonic scale.
local steps = { 0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24 }
function Audio:coin()
	self.combo = math.min(self.combo + 1, #steps)
	self.comboT = 1.4
	self:play("volume_slider.ogg", 0.5, 1.5 * 2 ^ (steps[self.combo] / 12))
end
function Audio:event(e, s)
	if e.type == "pop" then self:play("action_jump.mp3", 0.4, 1.15)
	elseif e.type == "bounce" then self:play("action_jump.mp3", 0.75, 0.62 + 0.05 * math.min(e.n or 1, 6)); self:play("volume_slider.ogg", 0.3, 0.7)
	elseif e.type == "land" and s.airT > 0.25 then self:play("action_jump_land.mp3", if e.grade == "slam" or e.grade == "heavy" then 0.9 else 0.5, if e.grade == "slam" then 0.7 else 1)
	elseif e.type == "latch" then self:play("action_footsteps_plastic.mp3", 0.5, 2.6)
	elseif e.type == "bail" then self:play("action_get_up.mp3", 0.7, 0.9)
	elseif e.type == "trick" then self:play("volume_slider.ogg", 0.35, 1.1) end
end
function Audio:splash() self:play("impact_water.mp3", 0.8, 1) end
function Audio:chime(n) for i = 0, n do task.delay(i * 0.09, function() self:play("volume_slider.ogg", 0.5, 1.5 * 2 ^ (({ 0, 4, 7, 12, 16 })[i + 1] / 12)) end) end end
return Audio
