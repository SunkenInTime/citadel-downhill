--!native
--!optimize 2
local Raster = {}
-- Fill a half-open interval on each scanline. A shared edge belongs to
-- exactly one triangle, even when the cloth folds over itself.
function Raster.fill(mask, a, b, c, size, pitch, originIndex)
	if a.Y > b.Y then
		a, b = b, a
	end
	if b.Y > c.Y then
		b, c = c, b
	end
	if a.Y > b.Y then
		a, b = b, a
	end
	local top, middle, bottom = math.max(1, math.ceil(a.Y)), math.ceil(b.Y), math.min(size - 1, math.ceil(c.Y))
	if bottom <= top then
		return
	end
	local long = (c.X - a.X) / (c.Y - a.Y)
	local short = if middle > top then (b.X - a.X) / (b.Y - a.Y) else 0
	local x, u = a.X + (top - a.Y) * long, a.X + (top - a.Y) * short
	local turn = math.max(middle, top)
	for j = top, bottom - 1 do
		if j == turn then
			short = (c.X - b.X) / (c.Y - b.Y)
			u = b.X + (j - b.Y) * short
		end
		local lo = math.max(1, math.ceil(math.min(x, u)))
		local hi = math.min(size - 1, math.ceil(math.max(x, u)))
		if hi > lo then
			buffer.fill(mask, originIndex + j * pitch + lo, 255, hi - lo)
		end
		x, u = x + long, u + short
	end
end

return Raster
