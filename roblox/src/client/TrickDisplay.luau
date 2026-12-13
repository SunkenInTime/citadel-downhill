-- The web indicator supplies labels, timing, scores and charge thresholds.
-- Keep the text in the open sky and the meter under the action it measures.
local UI = require(script.Parent.UI)
local measure = game:GetService("TextService")
local Display = {}
local tones = {
	butter = "ffe39a",
	clean = "bff5dc",
	heavy = "e2e5ff",
	slam = "ffaaa6",
	bail = "ffaaa6",
	sketchy = "ffc6aa",
	boost = "ffdcb4",
	super = "ffc27e",
	crown = "dcd5ff",
}
local ramp = {
	[0] = ColorSequence.new(UI.white),
	ColorSequence.new(Color3.fromHex("7fe8b0"), Color3.fromHex("ffe08a")),
	ColorSequence.new({
		ColorSequenceKeypoint.new(0, Color3.fromHex("ffd36a")),
		ColorSequenceKeypoint.new(0.6, Color3.fromHex("ff7a4a")),
		ColorSequenceKeypoint.new(1, Color3.fromHex("ff4d5e")),
	}),
}

local function line(parent, x, y, width, size, bold)
	local o = UI.softText(UI.label(parent, "", x - width / 2, y, width, 28, size, UI.white, bold))
	o.RichText = true
	o.TextWrapped = false
	o.Visible = false
	return o
end

local function tint(text, color) return '<font color="#' .. color .. '">' .. text .. "</font>" end

-- These names are a fixed vocabulary from the game. Thin spaces give the
-- capitals the tracking of hud.css without stretching the text vertically.
local function caps(text)
	local chars = {}
	for ch in string.gmatch(string.upper(text), utf8.charpattern) do
		table.insert(chars, ch)
	end
	return table.concat(chars, utf8.char(0x200A))
end

local function markup(view, compact)
	local parts = {}
	for i, text in view.chips do
		if i > 1 then table.insert(parts, "·") end
		local chip = caps(text)
		if view.lost then chip = "<s>" .. chip .. "</s>" end
		table.insert(parts, if view.live == i - 1 then "<b>" .. chip .. "</b>" else tint(chip, "ddd8ff"))
	end
	if view.badge then
		table.insert(parts, tint("<b><u>" .. caps(view.badge) .. "</u></b>", tones[view.tone] or "ffffff"))
	end
	if view.score then table.insert(parts, view.score) end
	if not compact and view.mult and view.mult > 1.001 then
		table.insert(parts, tint(string.format("│  line ×%.1f", view.mult), "ddd8ff"))
	end
	return table.concat(parts, "  ")
end

local function hints(source)
	if source == "touch" then
		return "<u>Trick</u>   or   <u>Spin</u>   ·   + a stick direction",
			"Stick to carve    ·    Hop    ·    Spin to transfer"
	end
	local pad = source == "pad"
	local trick, spin = if pad then "X" else "LMB", if pad then "Y" else "RMB"
	local air =
		string.format("<b><u>%s</u>  trick     ·     <u>%s</u>  spin / flip</b>      + a direction", trick, spin)
	local rail = string.format(
		"<u>%s</u>  carve &amp; slide     ·     <u>%s</u>  hop     ·     <u>%s</u>  transfer",
		if pad then "LS" else "A  D",
		if pad then "A" else "SPACE",
		spin
	)
	return air, rail
end

function Display.new(hud, app, bottom)
	local run, feedback = app.run, app.feedback
	local w, h = hud.w, hud.h
	local touch = hud.source == "touch"
	local y = h - bottom + 3
	local keys = hud.source == "key"
	local limit = if keys then w - 388 elseif touch then w - 206 else w - 236
	local width = math.min(w - 26, if touch then (if w < 690 then 456 else 475) else 648)
	-- Keep the main readout centred. On a small display only a long chain
	-- moves slightly left so it clears the input strip.
	local center = w / 2
	local text = line(hud.root, w / 2, y, width, 16, false)
	local hint = line(hud.root, w / 2, y, math.min(width, 393), 14, true)
	local air, rail = hints(hud.source)
	local track = UI.frame(hud.root, 0, y + 29, 80, 2, UI.white, 0.59)
	local filled = UI.frame(track, 0, 0, 0, 2, UI.white)
	local gradient = Instance.new("UIGradient")
	gradient.Parent = filled
	local calls = { line(hud.root, 0, 0, 210, 16, false), line(hud.root, 0, 0, 210, 16, false) }
	local last, lastStage, began, left = nil, nil, 0, nil
	return function()
		local indicator = feedback.indicator
		local view = indicator.view
		local t = run.t
		local inAir, grinding = indicator.airHint, indicator.railHint
		if run.result then
			view, inAir, grinding = nil, false, false
		end
		hint.Visible = inAir or grinding
		if hint.Visible then
			hint.Text = if grinding then rail else air
			local x = (w - hint.Size.X.Offset) / 2
			if keys and w >= 820 and not grinding then x = math.min(x, limit - hint.Size.X.Offset) end
			hint.Position = UDim2.fromOffset(x, y + (if grinding then 38 else 0))
		end
		for i, o in calls do
			local c = feedback.floating[i]
			local age = if c then (t - c.start) / 0.9 else 1
			o.Visible = age >= 0 and age < 1 and not run.result
			if o.Visible then
				o.Text = c.text
				o.TextSize = if c.quiet then 13 else 16
				local alpha = math.clamp(math.min(age / 0.15, (1 - age) / 0.25), 0, 1)
					* (if c.quiet then 0.64 else 1)
				o.TextTransparency = 1 - alpha
				o.TextStrokeTransparency = 1 - 0.37 * alpha
				local py = math.min(c.y * h, y - 34)
				if i == 1 and feedback.floating[2] and feedback.floating[2].start >= c.start then
					py -= 21
				end
				o.Position = UDim2.fromOffset(c.x * w - 105, py - 7 - age * 14)
			end
		end
		if view then
			left = nil
			local key = table.concat(view.chips, "|")
				.. (view.badge or "")
				.. (view.score or "")
				.. tostring(view.live)
				.. tostring(view.mult)
				.. tostring(view.lost)
			if last ~= key then
				text.Text = markup(view, false)
				local function extent()
					return measure:GetTextSize(text.ContentText, 16, UI.heavy, Vector2.new(4000, 40)).X + 3
				end
				local length = extent()
				if length > width and view.mult then
					-- The same multiplier remains next to the score.
					text.Text = markup(view, true)
					length = extent()
				end
				text.TextSize = math.clamp(math.floor(16 * width / length), 10, 16)
				center = if touch or w < 820 then w / 2 else math.min(w / 2, limit - math.min(length, width) / 2)
				last, began = key, t
				if view.bar ~= nil or view.track then
					local span = measure:GetTextSize(caps(view.chips[1]), 16, UI.heavy, Vector2.new(300, 40)).X
					-- Only the action fills. The multiplier sits outside the bar.
					local extra = 0
					if view.mult and view.mult > 1.001 then
						local suffix = string.format("  │  line ×%.1f", view.mult)
						extra = measure:GetTextSize(suffix, 16, UI.medium, Vector2.new(220, 40)).X
					end
					track.Position = UDim2.fromOffset(center - (span + extra) / 2, y + 29)
					track.Size = UDim2.fromOffset(span, 2)
				end
			end
			text.Visible = true
			track.Visible = view.bar ~= nil or view.track == true
			if track.Visible then
				local stage = view.stage or 0
				if lastStage ~= stage then
					gradient.Color = ramp[stage]
					lastStage = stage
				end
				filled.Size = UDim2.fromScale(math.clamp(view.bar or 0, 0, 1), 1)
			end
		else
			track.Visible = false
			left = left or t
			if inAir or t - left >= 0.2 or run.result then
				last = nil
				text.Visible = false
			end
		end
		if text.Visible then
			local fade = math.clamp(if left then (t - left) / 0.2 else 1 - (t - began) / 0.16, 0, 1)
			text.TextTransparency = fade
			text.TextStrokeTransparency = 0.63 + 0.37 * fade
			text.Position = UDim2.fromOffset(center - width / 2, y + fade * 6)
		end
	end
end

return Display
