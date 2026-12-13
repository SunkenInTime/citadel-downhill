local U = game:GetService("UserInputService")
local Actions = game:GetService("ContextActionService")
local Gui = game:GetService("GuiService")
local keys = require(game:GetService("ReplicatedStorage").Engine.config.controls)
local PAD, TOUCH = keys.PAD, keys.TOUCH
local Controls = {}
Controls.__index = Controls

-- Esc and Start belong to the Roblox menu. P and the left D-pad take
-- their place without interfering with chat, navigation or system UI.
local bindings = {
	N="mute", V="crew", P="pause", M="grid", B="edit", T="slow", G="ghost", Tab="guide",
	LeftBracket="previous", RightBracket="next", KeypadEnter="confirm",
	ButtonA="light", ButtonB="heavy", ButtonL1="heavy", ButtonX="trick", ButtonY="style",
	ButtonSelect="restart", ButtonL3="camera", ButtonR3="hud", ButtonR1="edit",
	DPadLeft="left", DPadRight="right", DPadUp="up", DPadDown="down",
	ButtonR2="rt", ButtonL2="lt", Thumbstick1="stick", Thumbstick2="weight",
}
local alias = {Enter="Return",ShiftLeft="LeftShift",ShiftRight="RightShift"}
for name,codes in keys.KEYS do
	for _,code in codes do
		if code=="Escape" then continue end
		local native = alias[code] or code:gsub("^Key",""):gsub("^Arrow","")
		bindings[native] = name
	end
end
local function ramp(x,a,b) return math.clamp((x-a)/(b-a),0,1) end
local function axis(x) return math.sign(x)*ramp(math.abs(x),PAD.deadzone,1) end
local function power(x) return math.sign(x)*math.abs(x)^PAD.steerCurve end

function Controls:reset()
	self.held,self.byInput,self.press,self.release = {},{},{},{}
	self.lt,self.rt,self.stick,self.weight,self.touch = 0,0,Vector2.zero,Vector2.zero,Vector2.zero
	self.flick,self.loaded,self.menuDir = false,-math.huge,nil
end

function Controls:clearEdges()
	table.clear(self.press)
	table.clear(self.release)
end

function Controls:down(input,name,source)
	if self.byInput[input] then return end
	self.source = source
	if self.action(name,source,input) then return end
	self.byInput[input] = name
	self.held[name] = (self.held[name] or 0)+1
	if self.held[name]==1 then self.press[name]=true end
end

function Controls:up(input)
	local name = self.byInput[input]
	if not name then return end
	self.byInput[input] = nil
	local count = self.held[name]-1
	if count==0 then
		self.held[name]=nil
		self.release[name]=true
	else
		self.held[name]=count
	end
end

function Controls:analog(name,p)
	if name=="rt" or name=="lt" then
		local travel = ramp(p.Z,PAD.triggerDeadzone,1)
		if travel>0 and self[name]==0 then self.source="pad" end
		self[name]=travel
		return
	end
	local value = Vector2.new(axis(p.X),axis(p.Y))
	local prev = self[name]
	if (value.X~=0 and prev.X==0) or (value.Y~=0 and prev.Y==0) or (value-prev).Magnitude>0.21 then self.source="pad" end
	self[name]=value
	if name=="weight" then
		if -p.Y>PAD.weightDown then
			self.loaded=os.clock()
		elseif p.Y>PAD.weightUp and os.clock()-self.loaded<PAD.flickWindow/1000 then
			self.loaded=-math.huge
			self.flick=true
			self.press.light=true
		end
		return
	end
	local dir
	if value.Magnitude>0.55 then
		if math.abs(value.X)>math.abs(value.Y) then dir=if value.X<0 then "left" else "right"
		else dir=if value.Y>0 then "up" else "down" end
	end
	if dir and dir~=self.menuDir then self.action(dir,"pad","stick") end
	self.menuDir=dir
end

function Controls.new(action,canRide)
	local self = setmetatable({action=action, source=if U.TouchEnabled and not U.KeyboardEnabled then "touch" else "key"}, Controls)
	self:reset()
	local codes = {}
	for code in bindings do table.insert(codes,Enum.KeyCode[code]) end
	Actions:BindActionAtPriority("CitadelControls",function(_,state,input)
		local code = input.KeyCode.Name
		local name = bindings[code]
		if not name or U:GetFocusedTextBox() or Gui.MenuIsOpen then return Enum.ContextActionResult.Pass end
		local pad = input.UserInputType.Name:sub(1,7)=="Gamepad"
		local ends = state==Enum.UserInputState.End or state==Enum.UserInputState.Cancel
		if name=="rt" or name=="lt" or name=="stick" or name=="weight" then
			self:analog(name,if ends then Vector3.zero else input.Position)
		elseif state==Enum.UserInputState.Begin then
			self:down(code,name,if pad then "pad" else "key")
		elseif ends then self:up(code) end
		return Enum.ContextActionResult.Sink
	end,false,Enum.ContextActionPriority.High.Value+50,unpack(codes))

	U.InputBegan:Connect(function(input,used)
		if input.UserInputType==Enum.UserInputType.Touch then self.source="touch";return end
		if used or not canRide() then return end
		local button = input.UserInputType
		if button==Enum.UserInputType.MouseButton1 then self:down(button,"trick","key") end
		if button==Enum.UserInputType.MouseButton2 then self:down(button,"style","key") end
	end)
	U.InputEnded:Connect(function(input)
		self:up(input.UserInputType)
		self:up(input)
	end)
	Gui.MenuOpened:Connect(function() self:reset() end)
	U.WindowFocusReleased:Connect(function() self:reset() end)
	U.TextBoxFocused:Connect(function() self:reset() end)
	U.GamepadDisconnected:Connect(function() self:reset();self.source="key" end)
	return self
end

function Controls:sample(out)
	local h,pressed = self.held,self.press
	local steer = (if h.right then 1 else 0)-(if h.left then 1 else 0)
	local up,down = if h.up then 1 else 0,if h.down then 1 else 0
	local pitch = down-up
	local heavy = if h.heavy then 1 else 0
	local sx,sy = self.stick.X,self.stick.Y
	if sx~=0 then steer=power(sx) end
	if sy~=0 then pitch=-sy end
	up,down = math.max(up,self.rt),math.max(down,self.lt)
	local wx,wy = self.weight.X,self.weight.Y
	if -wy>PAD.weightDown or self.flick or os.clock()-self.loaded<PAD.flickWindow*0.0006 then heavy = 1 end
	local p = self.touch
	if p.Magnitude>TOUCH.deadzone then
		local v = p.Unit*ramp(p.Magnitude,TOUCH.deadzone,1)
		if v.X~=0 then steer=math.sign(v.X)*math.min(1,math.abs(v.X)/TOUCH.steerFull)^TOUCH.steerCurve end
		up = math.max(up,ramp(-v.Y,TOUCH.pedalFrom,TOUCH.pedalFull))
		down = math.max(down,ramp(v.Y,TOUCH.pedalFrom,TOUCH.pedalFull))
		if v.Y~=0 then pitch=math.sign(v.Y)*ramp(math.abs(v.Y),0,TOUCH.pedalFull) end
	end
	out.steer,out.pitch,out.up,out.down,out.heavy = steer,pitch,up,down,heavy
	out.bikeX = if math.abs(wx)>math.abs(wy)*PAD.whipDominance then power(wx) else 0
	out.light = h.light~=nil or self.flick
	out.trick,out.style = h.trick~=nil or pressed.trick==true,h.style~=nil or pressed.style==true
	out.lightPressed,out.lightReleased = pressed.light==true,self.release.light==true
	out.trickPressed,out.stylePressed = pressed.trick==true,pressed.style==true
	self:clearEdges()
	if self.flick then self.flick=false;self.release.light=true end
end

return Controls
