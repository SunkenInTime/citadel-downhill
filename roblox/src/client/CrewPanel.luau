local Players=game:GetService("Players")
local Ride=require(game:GetService("ReplicatedStorage").Race.Ride)
local UI=require(script.Parent.UI)
local CrewPanel={}

function CrewPanel.shortcut(hud,app)
	local crew=app.crew
	crew.countdown=nil
	local n=#Players:GetPlayers()
	if not crew.lobby or (n<2 and not app.run.homeGrid) then return end
	local w,h=hud.w,hud.h
	local title=app.state=="title"
	local extra=if app.controls.source=="key" then "   V" else ""
	local text=if n<2 then "My grid" elseif title then "Ride together" else "Riders  ·  "..n
	local width=if title then 171 else 123
	local x,y=if title then w-width-19 else (w-width)/2, hud.safe+3
	local touch=hud.source=="touch"
	if title and h>w then x,y=(w-width)/2,h-134 end
	-- The middle of the sandbox is for the obstacle label. Keep the
	-- rider shortcut above the right toolbar, clear of Roblox's menu.
	if not title and (app.run.mode=="park" or not touch or w>=720) then
		if app.run.mode=="park" then x=w-width-17 end
		y=math.max(4,(hud.safe-(if touch then 45 else 34))/2)
	end
	local b=UI.button(hud.root,text..extra,x,y,width,if touch then 45 else 34,function() crew:toggle() end,UI.navy,UI.ivory,14,17)
	b.BackgroundTransparency=0.17
	if title then return end
	local label=UI.button(hud.root,"",math.floor((w-270)/2),math.max(y+46,h*0.29),270,52,
		function() crew:cancel() end,UI.navy,UI.gold,15,12)
	label.Visible=false
	crew.countdown=function()
		local now=workspace:GetServerTimeNow()
		local go=crew.goUntil and crew.goUntil>now
		label.Visible=(crew.waiting or go)==true
		if not label.Visible then return end
		local start=crew.start
		label.TextSize=if start then 31 else 15
		label.Text=if go then "GO" elseif start then tostring(math.clamp(math.ceil(start-now),1,3)) else "Waiting for riders  ·  Cancel"
	end
end

function CrewPanel.render(hud,app)
	local crew=app.crew
	local riders=Players:GetPlayers()
	table.sort(riders,function(a,b) return a.Name<b.Name end)
	local w,h=hud.w,hud.h
	local wide=math.min(536,w-24)
	local actions,rows={},{}
	local function add(item,title,detail,button,accent)
		table.insert(actions,item)
		table.insert(rows,{title,detail,button,accent})
	end
	for _,p in riders do
		if p==Players.LocalPlayer then continue end
		local course=p:GetAttribute("RideCourse")
		local ready=p:GetAttribute("LinedUp")
		local index=p:GetAttribute("RideStart") or 0
		if course then
			add(p,p.DisplayName,Ride.label(course,index)..(if ready then "  ·  Waiting" else ""),
				if ready then "Race" else "Join",true)
		end
	end
	if crew.before=="ride" and #riders>1 then
		add("ready","Line up here","Restart and wait for another rider.","Ready")
	end
	if app.run.homeGrid then add("mine","My sandbox","Return to your own grid.","Ride") end
	local noCourse=#rows==0
	add("close","Back",nil,"")
	crew.actions=actions
	crew.option=math.min(#actions,crew.option)
	local count=math.min(#rows,math.max(2,math.floor((h-hud.safe-123)/61)))
	local height=118+61*count
	local start=math.clamp(crew.option-count+1,1,#rows-count+1)
	UI.frame(hud.root,0,0,w,h,Color3.fromHex("071D37"),0.4)
	local p=UI.panel(hud.root,(w-wide)/2,math.max(hud.safe,(h-height)/2),wide,height)
	UI.label(p,"Ride together",18,11,wide-90,31,23,UI.ink,true,"left")
	local message=crew.message or (if noCourse then "Nobody’s riding yet. Start a course so others can join you."
		else "Join a course or meet at the starting line for a countdown.")
	local label=UI.label(p,message,19,42,wide-37,36,14,UI.dim,false,"left")
	label.TextWrapped=true
	local function change(dir)
		crew.option=math.clamp(crew.option+dir,1,#rows)
		hud:render(app)
	end
	if #rows>count then
		UI.button(p,"↑",wide-91,7,35,32,function() change(-count) end,UI.pale)
		UI.button(p,"↓",wide-49,7,35,32,function() change(count) end,UI.pale)
	end
	for i=start,start+count-1 do
		local row,item=rows[i],actions[i]
		local chosen=i==crew.option
		local line=UI.button(p,"",12,86+(i-start)*61,wide-24,55,function() crew:choose(item) end,
			if chosen then UI.blue else UI.white)
		if not chosen then UI.stroke(line,UI.edge) end
		local title=UI.label(line,row[1],12,if row[2] then 5 else 0,wide-130,if row[2] then 22 else 55,16,if chosen then UI.white else UI.ink,true,"left")
		title.TextTruncate=Enum.TextTruncate.AtEnd
		if row[2] then
			local detail=UI.label(line,row[2],12,27,wide-125,21,13,if chosen then UI.white else UI.dim,false,"left")
			detail.TextTruncate=Enum.TextTruncate.AtEnd
			UI.label(line,row[3],wide-119,0,80,55,15,if chosen then UI.white else UI.blue,true,"right")
		end
	end
	UI.label(p,if #rows>count then start.."–"..(start+count-1).." of "..#rows else "Joining keeps your original grid for this session.",12,height-30,wide-24,22,12,UI.dim)
end

return CrewPanel
