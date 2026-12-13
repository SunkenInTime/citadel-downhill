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

function Sandbox:select(index,hover)
	self.choice = index
	if self.highlight then self.highlight(hover) end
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
			self:select((self.choice+(if vertical then dir else dir*self.rows))%#runs.stations)
		end
	end
end

function Sandbox:map(hud)
	local app,r = self.app,self.app.run
	local grid = self.page=="yard"
	local touch = hud.source=="touch"
	local w,h = hud.w,hud.h
	local height = math.min(662,h-hud.safe-12)
	local side = height<530 and w>=766
	local width = math.min(if side then 982 else 865,w-22)
	local narrow = width<655
	local x,y = (w-width)/2,math.max(hud.safe,(h-height)/2)
	UI.frame(hud.root,0,0,w,h,UI.ink,0.69)
	local panel = UI.panel(hud.root,x,y,width,height)
	local bar = if side then math.min(width*0.24,218) else width
	local pad = if narrow or side then 11 else 18
	local target = if touch then 44 else 38
	UI.icon(panel,"cube",pad+2,15,25)
	UI.label(panel,"Sandbox",pad+36,6,bar-pad-81,44,if side then 18 else 22,UI.ink,true,"left")
	local close = UI.button(panel,"",bar-48,4,44,48,function() app:resume() end)
	UI.icon(close,"close",12,14,20,UI.ink)
	local tabs = {{"yard","Practice grid",118},{"park","Downhill courses",158},{"edit","Edit spot",98}}
	local dx,dy = pad,53
	for _,tab in tabs do
		local current = self.page==tab[1]
		local span = if side then bar-pad*2 elseif narrow then (bar-pad*2-8)*tab[3]/374 else tab[3]
		UI.button(panel,tab[2],dx,dy,span,target,function()
			self:open(tab[1],if grid and tab[1]=="edit" then self.choice else nil)
		end,if current then UI.blue else nil,if current then UI.white else UI.ink,14)
		if side then dy+=target+2 else dx+=span+4 end
	end
	local hint = if grid then (if touch then "Pick a spot, then ride or edit it." else "Pick a spot to ride or edit. Ride ↑ to reach the next one.") else ""
	local captionY = if side then dy+2 else dy+target+3
	local captionH = if side then height-captionY-2*target-21 elseif narrow then 51 else 34
	local caption = UI.label(panel,hint,pad+2,captionY,bar-2*pad-4,math.max(1,captionH),14,UI.dim,false,"left")
	caption.TextWrapped=true
	caption.Visible=captionH>=36 or (not side and not narrow)
	if side then
		caption.TextScaled=true
		Instance.new("UITextSizeConstraint",caption).MaxTextSize=14
		UI.frame(panel,bar,14,1,height-28,UI.edge)
	end

	-- The grid matches the physical yard, with the start at the bottom.
	-- Courses scroll independently so each row stays an easy tap.
	local cols = if grid then 5 elseif narrow then 2 else 3
	local rows = 30/cols
	self.rows=rows
	local gap = if side or narrow then 4 else 6
	local top = if side then 10 else captionY+captionH+3
	local left = if side then bar+9 else pad
	local span = width-left-pad
	local listHeight = height-top-(if side then 10 else target+27)
	local ch = math.max(if touch then 44 else 32,(listHeight-4-(rows-1)*gap)/rows)
	local fullHeight = math.ceil(rows*(ch+gap)-gap+4)
	local scroll = fullHeight>listHeight+1
	local list = UI.scroll(panel,left,top,span,listHeight,fullHeight)
	local cw = (span-4-(if scroll then 7 else 0)-(cols-1)*gap)/cols
	local tiles = {}
	for i = 0,29 do
		local row = if grid then 5-math.floor(i/5) else i%rows
		local col = if grid then i%5 else math.floor(i/rows)
		local px,py = 2+col*(cw+gap),2+row*(ch+gap)
		local piece = r.layout[i+1].piece
		local name = if grid then yard.pieces[piece] else runs.stations[i+1].name
		local btn = UI.button(list,"",px,py,cw,ch,function()
			local chosen=self.choice==i
			self:select(i)
			if chosen or app.controls.source~="touch" then self:apply() end
		end,UI.white)
		local edge = UI.stroke(btn,UI.edge)
		local icon,title
		if grid then
			local size = math.clamp(ch*0.4,15,28)
			icon=UI.icon(btn,piece,(cw-size)/2,ch*0.09,size)
			title=UI.label(btn,name,2,ch*0.50,cw-4,ch*0.47,14,UI.ink,true)
		else
			icon=UI.label(btn,string.format("%02d",i+1),2,0,29,ch,12,UI.blue,true)
			title=UI.label(btn,name..(if r.best[i] then "  ✓" else ""),32,0,cw-36,ch,14,UI.ink,true,"left")
		end
		if cw<143 or ch<44 then
			title.TextScaled=true
			Instance.new("UITextSizeConstraint",title).MaxTextSize=if grid and narrow then 12 else 14
		end
		btn.MouseEnter:Connect(function() if app.controls.source=="key" then self:select(i,true) end end)
		table.insert(tiles,{button=btn,border=edge,title=title,icon=icon,name=name,top=py})
	end
	if not side then UI.frame(panel,pad,height-target-20,width-2*pad,1,UI.edge) end
	UI.button(panel,"Exit sandbox",pad,height-target-10,if side then bar-2*pad else 130,target,function() app:start("title") end,nil,UI.ink,14)
	local rideWidth=if side then bar-2*pad else math.min(236,width-2*pad-134)
	local ride = UI.button(panel,"",bar-pad-rideWidth,height-target-10-(if side then target+3 else 0),rideWidth,target,function() self:apply() end,UI.blue,UI.white,14)
	local rideLimit=Instance.new("UITextSizeConstraint",ride)
	ride.TextScaled=true
	rideLimit.MaxTextSize=14
	self.highlight = function(hover)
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
				if scroll and not hover then
					local scale = hud.scale.Scale
					local offset = math.clamp(list.CanvasPosition.Y/scale,tile.top+ch+2-listHeight,tile.top-2)
					list.CanvasPosition=Vector2.new(0,offset*scale)
				end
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
	local below = w<700
	local width = math.min(if below then w-22 else w*0.51,416)
	local height = math.min(if below then math.min(h*0.61,508) else 530,h-hud.safe-14)
	local short = height<460
	local side = short and not below
	local x = if below then (w-width)/2 else 16
	local y = if below then h-height-14 else math.max(hud.safe,(h-height)/2)
	UI.frame(hud.root,0,0,w,h,UI.paper)
	local left = if below then 0 else x+width-14
	local previewH = if below then y+3 elseif side then h-108 else h
	self.bench = Workbench.new(hud.root,left,0,w-left,previewH)
	local p = UI.panel(hud.root,x,y,width,height)
	UI.icon(p,"edit",17,17,22)
	UI.label(p,string.format("Edit spot %02d",self.choice+1),49,7,width-100,40,20,UI.ink,true,"left")
	local cancel = function() app:resume() end
	local close = UI.button(p,"",width-53,4,48,46,cancel)
	UI.icon(close,"close",14,13,20,UI.ink)
	local restore = function()
		self.draft=yard:defaultPlot(self.choice)
		self.draft.solo,self.draft.speed=false,0
		self.row=1
		self:paintEditor(true)
	end
	UI.button(p,"Restore",width-141,6,81,44,restore,nil,UI.blue,14)
	local bottom = if side then UI.frame(hud.root,x+width+8,h-108,w-x-width-16,108,UI.paper) else p
	local footerW = if side then w-x-width-16 else width
	local footerH = if side then 108 else height
	local noteTop = if side then 2 else 50
	self.note=UI.label(bottom,"Tracing your ride…",16,noteTop,footerW-32,if side then 41 else 30,13,Color3.fromHex("AF3A26"),false,if side then nil else "left")
	self.note.TextWrapped=true
	self.entries={}
	local top = if side then 54 else 84
	local step = (height-top-(if side then 12 else 70))/6
	local fieldWidth=math.min(129,math.floor(width*0.32))
	local boxWidth=width-fieldWidth-32
	local arrow=if hud.source=="touch" then 51 else 36
	for i=1,6 do
		local row = UI.frame(p,16,top+(i-1)*step,width-32,step)
		local name = UI.label(row,"",0,0,fieldWidth-6,step,14,UI.ink,true,"left")
		name.TextWrapped=true
		local box = UI.frame(row,fieldWidth,3,boxWidth,step-6,UI.white,0,6)
		local edge = UI.stroke(box,UI.edge)
		local value = UI.label(box,"",34,0,boxWidth-68,step-6,14,UI.ink,true)
		value.TextScaled=true
		Instance.new("UITextSizeConstraint",value).MaxTextSize=14
		-- Give each arrow the full height of the row, including the gutter.
		for _,dir in {-1,1} do
			local hit=UI.button(box,"",if dir<0 then 0 else boxWidth-arrow,-3,arrow,step,function()
				self.row=i;self:adjust(dir)
			end)
			UI.label(hit,if dir<0 then "‹" else "›",if dir<0 then 0 else arrow-34,0,34,step,24,UI.blue,true)
		end
		UI.button(box,"",arrow,-3,boxWidth-2*arrow,step,function() self.row=i;self:adjust(1) end)
		self.entries[i] = {row=row,name=name,value=value,border=edge,box=box}
	end
	UI.frame(bottom,17,footerH-62,footerW-34,1,UI.edge)
	UI.button(bottom,"Cancel",16,footerH-54,79,44,cancel,nil,UI.ink,15)
	UI.button(bottom,"Apply & ride",footerW-162,footerH-54,146,44,function() self:apply() end,UI.blue,UI.white,15)
	self:paintEditor(true)
end

function Sandbox:render(hud)
	if self.page=="edit" then self:editor(hud) else self:map(hud) end
end

return Sandbox
