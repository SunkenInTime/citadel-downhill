-- The web mixer selects the recordings and calculates every gain, playback
-- rate and cutoff. This file supplies its Roblox audio graph and clock.
local SoundService=game:GetService("SoundService")
local Players=game:GetService("Players")
local storage=game:GetService("ReplicatedStorage")
local E=storage.Engine
local Mixer=require(E.audio.AudioEngine)
local new=require(E.lualib_bundle).__TS__New
local driftMax=require(E.config.tuning).DRIFT.angleMax
local bank=require(storage.Race.SoundBank).samples
local Audio={}
Audio.__index=Audio
local Voice={}
Voice.__index=Voice

-- A place opened without a sound pack has a small, quiet set of cues.
-- Roblox supplies these on the device. No catalogue or network dependency.
local stock={
	["bike/hop"]={"action_jump.mp3",0.34},
	["bike/landSoft"]={"action_jump_land.mp3",0.46},
	["bike/landHard"]={"action_jump_land.mp3",0.73},
	["bike/bell"]={"volume_slider.ogg",0.21},
	["world/bellGate"]={"volume_slider.ogg",0.18},
	["world/bellDeep"]={"volume_slider.ogg",0.14,0.59},
	["world/wind"]={"action_falling.ogg",0.22},
	["bike/grind"]={"action_footsteps_plastic.mp3",0.105},
}

local function wire(source,target)
	local w=Instance.new("Wire")
	w.SourceInstance,w.TargetInstance=source,target
	w.Parent=source
end

local function filter(parent,kind,frequency)
	local f=Instance.new("AudioFilter")
	f.FilterType=kind
	f.Frequency=frequency
	f.Parent=parent
	return f
end

local function compressor(parent,threshold,ratio,attack,release)
	local c=Instance.new("AudioCompressor")
	c.Threshold,c.Ratio,c.Attack,c.Release=threshold,ratio,attack,release
	c.Parent=parent
	return c
end

function Voice:cut()
	self.gain=0
	self.player.Volume=0
end

function Voice:set(gain,rate,now,tau,cutoff)
	local v=self.player
	local dt=math.clamp(now-self.last,0,0.1)
	self.last=now
	if gain<0.0001 and self.gain==0 then return end
	self.gain+=(gain-self.gain)*(1-math.exp(-dt/tau))
	if self.gain<0.0001 then self:cut();return end
	v.PlaybackSpeed=rate
	v.Volume=self.gain*self.volume
	if cutoff and self.filter then self.filter.Frequency=cutoff end
	if not v.IsPlaying then v:Play() end
end

local function makeLoop(io,channel,key)
	local id,gain=io:sample(key)
	if not id then return end
	local p=Instance.new("AudioPlayer")
	p.Name,p.Asset,p.Looping,p.Volume=channel,id,true,0
	p.Parent=io.root
	local node=p
	local f
	if channel=="chain" or channel=="freehub" then
		node=filter(p,Enum.AudioFilterType.Highpass12dB,if channel=="chain" then 80 else 120)
		wire(p,node)
	elseif channel=="wind" or channel=="cloth" or channel=="tireGrass" or channel=="tireStone" or channel=="skidDirt" then
		f=filter(p,Enum.AudioFilterType.Lowpass12dB,2000)
		node=f
		wire(p,node)
	end
	wire(node,io.buses[string.split(key,"/")[1]])
	return setmetatable({player=p,filter=f,volume=gain,gain=0,last=os.clock()},Voice)
end

function Audio.new()
	local self=setmetatable({currentTime=os.clock(),params={},loops={},buses={},indices={},clips={},shots=0},Audio)
	local root=Instance.new("Folder")
	root.Name,root.Parent="Citadel",SoundService
	self.root=root
	-- Temporary references exist only in an editor session. A published
	-- place may provide its own approved ids in Recordings instead.
	local live=storage:FindFirstChild("Recordings")
	local preview=game:GetService("RunService"):IsStudio() and storage:FindFirstChild("LocalRecordings")
	for _,record in bank do
		for _,path in record.files do
			local file=path:match("[^/]+$")
			local ref=(preview and preview:FindFirstChild(file)) or (live and live:FindFirstChild(file))
			if ref and ref:IsA("StringValue") then self.clips[path]=ref.Value end
		end
	end
	local high=filter(root,Enum.AudioFilterType.Highpass12dB,30)
	for _,name in {"bike","world","ui"} do
		local bus=Instance.new("AudioFader")
		bus.Name,bus.Parent=name,root
		bus.Volume=if name=="ui" then 0.8 else 1
		wire(bus,high)
		self.buses[name]=bus
	end
	local mix=compressor(root,-18,2.5,0.01,0.25)
	local master=Instance.new("AudioFader")
	master.Name,master.Volume,master.Parent="Master",Mixer.MASTER,root
	local limiter=compressor(root,-3,20,0.002,0.1)
	local speakers=Instance.new("AudioDeviceOutput")
	speakers.Player,speakers.Parent=Players.LocalPlayer,root
	wire(high,mix)
	wire(mix,master)
	wire(master,limiter)
	wire(limiter,speakers)
	self.master,self.limiter=master,limiter
	for channel,key in Mixer.LOOP_SAMPLES do self.loops[channel]=makeLoop(self,channel,key) end
	self.engine=new(Mixer.AudioEngine,self)
	return self
end

function Audio:meta(key)
	return bank[key]
end

function Audio:sample(key)
	local record=bank[key]
	if record then
		local files=record.files
		local index=(self.indices[key] or 0)%#files+1
		self.indices[key]=index
		local clip=self.clips[files[index]] or self.clips[files[1]]
		if clip then return clip,record.gain or 1,1 end
	end
	local cue=stock[key]
	if cue then return "rbxasset://sounds/"..cue[1],cue[2],cue[3] or 1 end
end

function Audio:duck(gain)
	self.buses.bike.Volume=gain
end

function Audio:ui(slot)
	return self:shot("ui/"..slot,{},"ui")
end

function Audio:shot(key,opts,bus)
	if self.engine.muted or self.shots>=16 then return false end
	local clip,gain,rate=self:sample(key)
	if not clip then return false end
	self.shots+=1
	local function play()
		local voice=Instance.new("AudioPlayer")
		voice.Name,voice.Asset=key,clip
		voice.Volume=(opts.gain or 1)*gain
		voice.PlaybackSpeed=(opts.rate or 1)*rate
		local node=voice
		if opts.lowpass then
			node=filter(voice,Enum.AudioFilterType.Lowpass12dB,opts.lowpass)
			wire(voice,node)
		end
		wire(node,self.buses[bus])
		voice.Parent=self.root
		local function done()
			if not voice.Parent then return end
			self.shots-=1
			voice:Destroy()
		end
		voice.Ended:Once(done)
		task.delay(opts.maxDur or 12,done)
		voice:Play()
	end
	if opts.delay then task.delay(opts.delay,play) else play() end
	return true
end

function Audio:reset()
	for _,loop in self.loops do loop:cut() end
	self.engine:onEvent({type="restart"})
end

function Audio:mute(value)
	self.engine.muted=value
	self.master.Volume=if value then 0 else Mixer.MASTER
end

function Audio:update(run,active,dt)
	self.currentTime=os.clock()
	if self.engine.muted then return end
	local s=run.s
	local p=self.params
	local v=if active then s.speed else 0
	local grounded=s.mode=="ground"
	p.mode=if active then s.mode else "ground"
	p.speed,p.capeFlutter,p.grounded=v,v,active and grounded
	p.pedaling,p.slide=active and s.pedaling,if active then s.slide else 0
	p.flow,p.tier,p.boost=s.flow,s.tier,if active then s.boostT else 0
	p.shadowed,p.gliding,p.still=s.shadowed,active and s.gliding,not active or s.stillness>0
	p.drift=if s.drifting then math.min(1,math.abs(s.driftAngle)/driftMax)
		elseif s.braking and grounded and v>4 then 0.3*math.min(1,v/16) else 0
	p.stone=s.stone
	p.railYaw=if s.mode=="grind" then math.abs(s.railYaw) else 0
	self.engine:update(p,dt)
end
return Audio
