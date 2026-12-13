local Ride = require(game:GetService("ReplicatedStorage").Race.Ride)
local E = game:GetService("ReplicatedStorage").Engine
local yard = require(E.world.course.yard)
local runs = require(E.world.course.park)
local UI = require(script.Parent.UI)
local Workbench = require(script.Parent.Workbench)
local Sandbox = {}
Sandbox.__index = Sandbox
local options = {
	approach=Ride.runups, speed=Ride.speeds, extra={"none",unpack(yard.approachItems)}, size={0,1,2},
}
local function fieldLabel(f,v)
	if f=="piece" then return yard.pieces[v] end
	if f=="extra" then return yard.pieces[v] or "None" end
	if f=="approach" then return v.." m" end
	if f=="speed" then return if v==0 then "Standing start" else v.." m/s" end
	return if v then "This spot only" else "Whole grid"
end

function Sandbox.new(app)
	return setmetatable({app=app},Sandbox)
end

function Sandbox:open(page,index)
	local run = self.app.run
	self.choice = index or (if page=="park" then run.line else run.spot)
	self.page = page
	if page=="edit" then
		local current = run.layout[self.choice+1]
		self.draft = table.clone(current)
		self.draft.speed,self.draft.solo = run.speed,run.solo
		self.row = 1
	end
	self.app:setState("map")
end

function Sandbox:apply()
	local r = self.app.run
	local page = self.page
	if page=="edit" then
		local draft = self.draft
		r.speed = draft.speed
		r:edit(self.choice,{piece=draft.piece,approach=draft.approach,size=draft.size,extra=draft.extra},draft.solo)
		page = "yard"
	end
	self.app:start("park",page,self.choice)
end

function Sandbox:select(index)
	self.choice = index
	if self.highlight then self.highlight() end
end

local function move(old,choices,dir)
	local i = table.find(choices,old) or 1
	return choices[(i-1+dir)%#choices+1]
end

function Sandbox:adjust(dir)
	local key = self.fields[self.row]
	local d = self.draft
	if key=="piece" then
		repeat d.piece=move(d.piece,yard.palette,dir) until yard:canPlace(d.piece,self.choice)
		d.size=1
	elseif key=="solo" then d.solo=not d.solo
	elseif key=="extra" then
		local v = move(d.extra or "none",options.extra,dir)
		d.extra = if v=="none" then nil else v
	else d[key]=move(d[key],options[key],dir) end
	self:paintEditor(true)
end

function Sandbox:action(name,source,key)
	local edit = self.page=="edit"
	if name=="back" or name=="pause" or name=="backToGate" or key=="ButtonB" then
		self.app:resume()
	elseif name=="confirm" or name=="light" then self:apply()
	elseif name=="guide" or name=="grid" or name=="trick" then self:open(if self.page=="yard" then "park" else "yard")
	elseif name=="edit" or name=="style" then self:open("edit",if self.page=="yard" then self.choice else nil)
	elseif name=="up" or name=="down" or name=="left" or name=="right" then
		local dir = if name=="up" or name=="left" then -1 else 1
		local vertical = name=="up" or name=="down"
		if edit then
			if vertical then self.row=(self.row-1+dir)%#self.fields+1;self:paintEditor(false)
			else self:adjust(dir) end
		elseif self.page=="yard" then
			self:select((self.choice+(if vertical then -dir*5 else dir))%#yard.defaults)
		else
			self:select((self.choice+(if vertical then dir else dir*10))%#runs.stations)
		end
	end
end

function Sandbox:map(hud)
	local app,r = self.app,self.app.run
	local grid = self.page=="yard"
	local w,h = hud.w,hud.h
	local width = math.min(865,w-32)
	local height = math.min(648,h-hud.safe-16)
	local compact = height<522 or width<690
	local x,y = (w-width)/2,math.max(hud.safe,(h-height)/2)
	UI.frame(hud.root,0,0,w,h,UI.ink,0.69)
	local panel = UI.panel(hud.root,x,y,width,height)
	UI.icon(panel,"cube",20,16,27)
	UI.label(panel,"Sandbox",56,8,width-105,44,23,UI.ink,true,"left")
	local close = UI.button(panel,"",width-58,5,52,48,function() app:resume() end)
	UI.icon(close,"close",16,14,20,UI.ink)
	local tabs = {{"yard","Practice grid",114},{"park","Downhill courses",158},{"edit","Edit spot",98}}
	local dx = 18
	for _, tab in tabs do
		local current = self.page==tab[1]
		UI.button(panel,tab[2],dx,51,tab[3],34,function()
			self:open(tab[1],if grid and tab[1]=="edit" then self.choice else nil)
		end,if current then UI.blue else nil,if current then UI.white else UI.ink,14)
		dx+=tab[3]+6
	end
	local hint = if grid then "Pick a spot to ride or edit. Ride ↑ to reach the next one." else "30 downhill courses   ·   410 m each"
	local caption = UI.label(panel,hint,19,88,width-36,31,if compact then 13 else 14,UI.dim,false,"left")
	local cols,rows = if grid then 5 else 3,if grid then 6 else 10
	local gap = if compact then 3 else 5
	local top = 122
	local cw = (width-36-(cols-1)*gap)/cols
	local ch = (height-top-76-(rows-1)*gap)/rows
	local tiles = {}
	for i = 0,29 do
		local row = if grid then 5-math.floor(i/5) else i%10
		local col = if grid then i%5 else math.floor(i/10)
		local px,py = 18+col*(cw+gap),top+row*(ch+gap)
		local piece = r.layout[i+1].piece
		local name = if grid then yard.pieces[piece] else runs.stations[i+1].name
		local btn = UI.button(panel,"",px,py,cw,ch,function() self.choice=i;self:apply() end,UI.white)
		local edge = UI.stroke(btn,UI.edge)
		local icon,title
		if grid then
			local size = math.clamp(ch*0.45,13,28)
			icon=UI.icon(btn,piece,(cw-size)/2,ch*0.11,size)
			title=UI.label(btn,name,2,ch*0.51,cw-4,ch*0.44,math.clamp(cw/10,11,14),UI.ink,true)
		else
			icon=UI.label(btn,string.format("%02d",i+1),3,0,32,ch,12,UI.blue,true)
			title=UI.label(btn,name..(if r.best[i] then "  ✓" else ""),36,0,cw-39,ch,if compact then 12 else 14,UI.ink,true,"left")
		end
		if compact then title.TextScaled=true;local size=Instance.new("UITextSizeConstraint",title);size.MaxTextSize=13 end
		btn.MouseEnter:Connect(function() if app.controls.source=="key" then self:select(i) end end)
		table.insert(tiles,{button=btn,border=edge,title=title,icon=icon,name=name})
	end
	UI.frame(panel,18,height-62,width-36,1,UI.edge)
	UI.button(panel,"Exit sandbox",16,height-52,130,39,function() app:start("title") end,nil,UI.ink,14)
	local ride = UI.button(panel,"",width-255,height-52,236,39,function() self:apply() end,UI.blue,UI.white,14)
	self.highlight = function()
		for j,tile in tiles do
			local on = self.choice==j-1
			tile.button.BackgroundColor3 = if on then UI.blue else UI.white
			tile.border.Color = if on then UI.blue else UI.edge
			tile.title.TextColor3 = if on then UI.white else UI.ink
			if grid then tile.icon.ImageColor3 = if on then UI.white else UI.blue
			else tile.icon.TextColor3 = if on then UI.pale else UI.blue end
			if on then
				ride.Text = "Ride "..tile.name
				if not grid then caption.Text=runs.stations[j].hint end
			end
		end
	end
	self.highlight()
end

local titles = {piece="Obstacle", approach="Run-up", speed="Starting speed",extra="Add to run-up",solo="When riding"}
function Sandbox:paintEditor(changed)
	local d = self.draft
	local spec = yard.dimensions[d.piece]
	self.fields = if spec then {"piece","size","approach","speed","extra","solo"} else {"piece","approach","speed","extra","solo"}
	for i,entry in self.entries do
		local field = self.fields[i]
		entry.row.Visible = field~=nil
		if not field then continue end
		if field=="size" then
			entry.name.Text = spec[1]
			local value = spec[d.size+2]
			local unit = if d.piece=="ice" then "%" elseif d.piece=="collapse" then " m/s" else " m"
			entry.value.Text = if d.piece=="belt" then math.abs(value).." m/s "..(if value<0 then "left" else "right") else value..unit
		else
			entry.name.Text = titles[field]
			entry.value.Text = fieldLabel(field,d[field])
		end
		entry.border.Color = if i==self.row then UI.blue else UI.edge
		entry.box.BackgroundColor3 = if i==self.row then UI.pale else UI.white
	end
	if changed then self.bench:refresh(self.app.run,self.choice,d,d.speed,self.note) end
end

function Sandbox:editor(hud)
	self.highlight = nil
	local app = self.app
	local w,h = hud.w,hud.h
	local below = w<720
	local width,height = math.min(w-28,402),math.min(if below then math.min(h*0.59,500) else 530,h-hud.safe-16)
	local x = if below then (w-width)/2 else 22
	local y = if below then h-height-16 else math.max(hud.safe,(h-height)/2)
	UI.frame(hud.root,0,0,w,h,UI.paper)
	local left = if below then 0 else x+width-14
	self.bench = Workbench.new(hud.root,left,0,w-left,if below then y+3 else h)
	local p = UI.panel(hud.root,x,y,width,height)
	UI.icon(p,"edit",18,18,24)
	UI.label(p,string.format("Edit spot %02d",self.choice+1),52,10,width-100,40,22,UI.ink,true,"left")
	local cancel = function() app:resume() end
	local close = UI.button(p,"",width-56,7,49,46,cancel)
	UI.icon(close,"close",15,13,20,UI.ink)
	self.note=UI.label(p,"Tracing your ride…",20,51,width-40,26,13,Color3.fromHex("AF3A26"),false,"left")
	self.entries={}
	local step = (height-198)/6
	for i=1,6 do
		local row = UI.frame(p,18,86+(i-1)*step,width-36,step)
		local name = UI.label(row,"",0,0,136,step,14,UI.ink,true,"left")
		local box = UI.frame(row,137,3,width-173,step-6,UI.white,0,6)
		local edge = UI.stroke(box,UI.edge)
		local value = UI.label(box,"",29,0,width-231,step-6,14,UI.ink,true)
		value.TextScaled=true
		local limit=Instance.new("UITextSizeConstraint",value)
		limit.MaxTextSize=14
		for _,dir in {-1,1} do
			UI.button(box,if dir<0 then "‹" else "›",if dir<0 then 0 else width-207,0,34,step-6,function()
				self.row=i;self:adjust(dir)
			end,nil,UI.blue,24)
		end
		UI.button(box,"",35,0,width-243,step-6,function() self.row=i;self:adjust(1) end)
		self.entries[i] = {row=row,name=name,value=value,border=edge,box=box}
	end
	UI.button(p,"Restore this spot",13,height-109,142,40,function()
		self.draft=yard:defaultPlot(self.choice)
		self.draft.solo,self.draft.speed=false,0
		self.row=1
		self:paintEditor(true)
	end,nil,UI.blue,14)
	UI.frame(p,17,height-64,width-34,1,UI.edge)
	UI.button(p,"Cancel",16,height-53,75,40,cancel,nil,UI.ink,15)
	UI.button(p,"Apply & ride",width-161,height-53,142,40,function() self:apply() end,UI.blue,UI.white,15)
	self:paintEditor(true)
end

function Sandbox:render(hud)
	if self.page=="edit" then self:editor(hud) else self:map(hud) end
end

return Sandbox
