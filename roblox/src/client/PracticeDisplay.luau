local Units = require(script.Parent.Units)
local Text = game:GetService("TextService")
local E = game.ReplicatedStorage.Engine
local yard = require(E.world.course.yard)
local runs = require(E.world.course.park)
local coach = require(E.ui.PracticeCoach)
local UI = require(script.Parent.UI)
local PracticeDisplay = {}
local function measure(str, size) return Text:GetTextSize(str, size, UI.heavy, Vector2.new(1600, 64)).X end

local function pinLayer(hud, app, barBottom, gapLeft, gapRight)
	local w, h = hud.w, hud.h
	local run = app.run
	local pins = {}
	for i = 1, 5 do
		local pin = {}
		local b = UI.button(hud.root, "", 0, 0, 88, 29, function()
			if pin.index then app:start("park", "yard", pin.index) end
		end, UI.white, UI.ink, 12, 16)
		local shadow = UI.stroke(b, UI.ink, 0.87)
		local notch = UI.frame(b, 38, 22, 10, 10, UI.white)
		notch.Rotation = 45
		pin.frame, pin.notch, pin.shadow = b, notch, shadow
		pin.text = UI.label(b, "", 34, 0, 74, 29, 12, UI.ink, true, "left")
		b.Visible = false
		table.insert(pins, pin)
	end
	local function show(spot, active, view, n, toast)
		local s = run.s
		local d = s.z - spot.z
		if d < 6 or d > 78 or math.abs(spot.x - s.x) > 43 then return n end
		local v, visible = view:WorldToViewportPoint(Vector3.new(spot.x, spot.top, spot.z - 6) * Units.studs)
		if not visible then return n end
		local x, y = v.X / hud.scale.Scale, v.Y / hud.scale.Scale - 17
		-- The label rises 29 points above its anchor. Leave enough
		-- room for the words on either side of the toolbar opening.
		local minimum = if x < 242 and (hud.source == "touch" or h < 531)
			then barBottom + 102
			elseif x < gapLeft + 76 or x > gapRight - 76 then barBottom + 28
			else 63
		if x < 76 or x > w - 76 or y < minimum or y > h * 0.63 then return n end
		for j = 1, n do
			local q = pins[j]
			if math.abs(x - q.x) < 146 and math.abs(y - q.y) < 54 then return n end
		end
		local pin = pins[n + 1]
		if pin.piece ~= spot.piece then
			if pin.icon then pin.icon:Destroy() end
			pin.icon = UI.icon(pin.frame, spot.piece, 11, 7, 16)
			pin.piece = spot.piece
			pin.text.Text = yard.pieces[spot.piece]
			local width = measure(pin.text.Text, 12) + 48
			pin.width = width
			pin.frame.Size = UDim2.fromOffset(width, 29)
			pin.text.Size = UDim2.fromOffset(width - 34, 29)
			pin.notch.Position = UDim2.fromOffset(width / 2 - 5, 22)
		end
		if toast then
			local top = toast.Position.Y.Offset
			if
				y + 10 > top
				and y - 35 < top + toast.Size.Y.Offset
				and math.abs(x - w / 2) < (pin.width + toast.Size.X.Offset) / 2 + 6
			then
				return n
			end
		end
		pin.index, pin.x, pin.y = spot.index, x, y
		pin.frame.Visible = true
		pin.frame.Position = UDim2.fromOffset(math.round(x - pin.width / 2), math.round(y - 29))
		local ink = if spot == active then UI.white else UI.ink
		pin.frame.BackgroundColor3 = if spot == active then UI.blue else UI.white
		pin.notch.BackgroundColor3 = pin.frame.BackgroundColor3
		pin.icon.ImageColor3, pin.text.TextColor3 = ink, ink
		return n + 1
	end
	return function(view, toast)
		local n = 0
		if not run.side then
			local spots = run.grid.spots
			local active = coach:closest(spots, run.s)
			if active then n = show(active, active, view, n, toast) end
			for _, spot in spots do
				if spot ~= active then n = show(spot, active, view, n, toast) end
				if n == #pins then break end
			end
		end
		for i = n + 1, #pins do
			pins[i].frame.Visible = false
		end
	end
end

local function toolbar(hud, app)
	local run, w, h = app.run, hud.w, hud.h
	local touch = hud.source == "touch"
	local compact = w < (if touch then 830 else 735)
	local side = if touch then 52 else 39
	local height = side - 6
	local glyph = if touch then 21 else 17
	local y = math.max(12, hud.safe)
	local function group(items, right)
		local width = 6
		for _, v in items do
			v[4] = math.max(v[4], if touch then side else 0)
			width += v[4]
		end
		local x = if right then w - 17 - width else 17
		local bar = UI.frame(hud.root, x, y, width, side, UI.white, 0.025, 8)
		UI.stroke(bar, UI.ink, 0.87)
		local px = 3
		for _, v in items do
			local selected = v[5] == true
			local ink = if selected then UI.white else UI.ink
			local button = UI.button(
				bar,
				"",
				px,
				3,
				v[4],
				height,
				function() app:command(v[1], "pointer") end,
				if selected then UI.blue else UI.white
			)
			if v[2] then
				UI.icon(
					button,
					v[2],
					(if v[3] == "" then (v[4] - glyph) / 2 else 7),
					(height - glyph) * 0.5,
					glyph,
					ink
				)
			end
			local space = if v[2] then glyph + 8 else 0
			UI.label(button, v[3], space, 0, v[4] - space, height, if touch then 14 else 13, ink, true)
			px += v[4]
		end
		return if right then x else x + width
	end
	local left = group(if compact
		then { { "grid", "map", "", 39 }, { "edit", "edit", "", 39 }, { "lines", "lines", "", 39 } }
		else {
			{ "grid", "map", "Grid", 69 },
			{ "edit", "edit", "Edit", 64 },
			{
				"lines",
				"lines",
				"Downhill",
				98,
			},
		})
	-- Keep the camera shortcut as an icon on small landscape phones.
	local labelCamera = w >= (if touch then 924 else 856)
	local right = group(
		if compact
			then {
				{ "camera", "camera", "", 39, run.side },
				{ "slow", nil, "½", 39, run.slow },
				{ "restart", "retry", "", 39 },
				{ "guide", nil, "?", 39 },
				{ "pause", "close", "", 39 },
			}
			else {
				{
					"camera",
					"camera",
					if not labelCamera then "" elseif run.side then "Follow" else "Side view",
					if labelCamera then 105 else side,
					run.side,
				},
				{ "slow", nil, "½ speed", 78, run.slow },
				{ "restart", "retry", "Retry", 76 },
				{ "guide", nil, "?", 33 },
				{ "pause", "close", "", 37 },
			},
		true
	)
	return y + side + 8, left, right
end

function PracticeDisplay.new(hud, app)
	local run, feedback, w, h = app.run, app.feedback, hud.w, hud.h
	local grid = run.route == "yard"
	local head, gapLeft, gapRight = toolbar(hud, app)
	local pins = grid and pinLayer(hud, app, head, gapLeft, gapRight)
	local touch = app.controls.source == "touch"
	local tiny = h < 531
	local left = touch or tiny
	local x, y = 19, if left then head else h - 86
	local speed = UI.label(hud.root, "", x, y, 108, 46, if left then 25 else 39, UI.ink, true, "left")
	local unit = UI.label(hud.root, "km/h", x, y + 6, 62, 40, 14, UI.ink, false, "left")
	local readout = UI.label(hud.root, "", x, y + 41, 242, 20, 13, UI.ink, true, "left")
	local top = if touch and w < 818 and h >= 640 then h - 226 else h - 20
	local headingSize = if touch then 13 else 11
	local hintSize = if touch then 17 else 15
	local goalSize = if touch then 15 else 13
	local width = math.min(
		w - 40,
		if touch then (if h >= 640 and w < 818 then 368 else math.clamp(w - 460, 272, 430)) else 413
	)
	local plate = UI.frame(hud.root, 0, 0, width, 75, UI.navy, 0.02, 7)
	UI.stroke(plate, UI.white, 0.86)
	local title = UI.label(plate, "", 5, 6, width - 10, 19, headingSize, Color3.fromHex("A5CAEF"), true)
	local key = UI.frame(plate, 0, 30, 28, 23, UI.gold, 0, 4)
	local cap = UI.label(key, "", 0, 0, 28, 23, 13, UI.navy, true)
	local action = UI.label(plate, "", 0, 27, width, 28, hintSize, UI.white, true)
	local goal = UI.label(plate, "", 12, 53, width - 24, 28, goalSize, UI.edge, true)
	goal.TextWrapped = true
	action.TextScaled = true
	Instance.new("UITextSizeConstraint", action).MaxTextSize = hintSize
	local previous = ""
	local progress
	if not grid then
		local track = UI.frame(hud.root, 0, 0, w, 4, UI.edge)
		progress = UI.frame(track, 0, 0, 0, 4, UI.blue)
	end
	return function(view, toast)
		local s = run.s
		local value = (if s.reversing then "−" else "") .. math.round(s.speed * 3.6)
		if value ~= speed.Text then
			speed.Text = value
			unit.Position = UDim2.fromOffset(x + measure(value, speed.TextSize) + 4, y + (if left then 5 else 12))
		end
		if pins then pins(view, toast) end
		if progress then
			progress.Size = UDim2.fromScale(math.clamp((run.course.start.z - s.z) / runs.runLength, 0, 1), 1)
		end
		local heading, button, hint, taskText, timing = feedback:cue(app.controls.source)
		title.Text = string.upper(heading)
		readout.Text = feedback.readout
		local content = button .. hint .. taskText
		if content ~= previous then
			previous = content
			local kb = if button == "" then 0 else math.max(27, measure(button, 13) + 13)
			local room = math.min(width - 32, measure(hint, hintSize) + kb + (if kb > 0 then 10 else 0))
			local box = math.min(
				width,
				math.max(204, room + 32, measure(taskText, goalSize) + 34, measure(title.Text, headingSize) + 34)
			)
			local tall = if taskText == ""
				then 64
				elseif measure(taskText, goalSize) > box - 24 then (if touch then 106 else 99)
				else 87
			plate.Position = UDim2.fromOffset((w - box) / 2, top - tall)
			plate.Size = UDim2.fromOffset(box, tall)
			title.Size = UDim2.fromOffset(box, 20)
			title.Position = UDim2.fromOffset(0, 6)
			key.Position = UDim2.fromOffset((box - room) / 2, 30)
			key.Size = UDim2.fromOffset(kb, 23)
			key.Visible = button ~= ""
			cap.Size, cap.Text = key.Size, button
			local shift = if kb > 0 then kb + 9 else 0
			action.Position = UDim2.fromOffset((box - room) / 2 + shift, 27)
			action.Size = UDim2.fromOffset(room - shift + 2, 28)
			action.Text = hint
			goal.Size = UDim2.fromOffset(box - 24, math.max(1, tall - 61))
			goal.Text = taskText
		end
		key.BackgroundColor3 = if timing == "now" then UI.green elseif timing == "soon" then UI.pale else UI.gold
	end
end

return PracticeDisplay
