-- JS builtins used by the shared simulation. Typed arrays keep zero-based
-- indexing and IEEE 754 rounding at every store, including terrain edits.
local J = {}
J.band = bit32.band
J.bor = bit32.bor
J.bxor = bit32.bxor
J.shr = bit32.rshift
J.sar = bit32.arshift

function J.imul(x, y)
	local lo = bit32.band(x, 65535) * y
	local hi = bit32.band(bit32.rshift(x, 16) * y, 65535) * 65536
	return bit32.band(lo + hi, 0xffffffff)
end

function J.hypot(x, y, z)
	return math.sqrt(x * x + y * y + (if z then z * z else 0))
end

function J.log1p(x)
	return math.log(1 + x)
end

function J.numberOr(x, fallback)
	if x and x ~= 0 and x == x then return x end
	return fallback
end

function J.truth(x)
	return x ~= nil and x ~= false and x ~= 0 and x ~= "" and x == x
end

-- One noise square covers many adjacent heightfield samples. Retain two
-- rows per octave, including the original hash callback's exact doubles.
local cache = {}
function J.corners(x,y,seed,hash)
	local bucket=seed%67
	local rows=cache[bucket]
	if not rows or rows.seed~=seed then
		rows={seed=seed}
		cache[bucket]=rows
	end
	local slot=y%2
	local row=rows[slot]
	if not row or row.y~=y then
		row={y=y}
		rows[slot]=row
	end
	local cell=row[x]
	if not cell then
		cell={a=hash(nil,x,y,seed),b=hash(nil,x+1,y,seed),c=hash(nil,x,y+1,seed),d=hash(nil,x+1,y+1,seed)}
		row[x]=cell
	end
	return cell
end

-- Only background world generation opts into a time budget. The CLI, sim,
-- sandbox edits and synchronous surface queries never yield.
local budgets=setmetatable({}, {__mode="k"})
function J.budget(seconds)
	local co=coroutine.running()
	budgets[co]=if seconds then {seconds=seconds,untilTime=os.clock()+seconds} else nil
end

function J.slice()
	local budget=budgets[coroutine.running()]
	if budget and os.clock()>=budget.untilTime then
		task.wait()
		budget.untilTime=os.clock()+budget.seconds
	end
end

-- The forward guard rows are all grass with no flowers or shadow.
-- Copy one RGBA row instead of calling __newindex on every channel.
-- Publish the boundary only after the height, paint and sun passes.
local grassRow
function J.finishHorizon(hf, first, after, profile)
	local width = hf.nx * 4
	if not grassRow or buffer.len(grassRow) ~= width then
		grassRow = buffer.create(width)
		for offset = 0, width - 1, 4 do buffer.writeu8(grassRow, offset, 255) end
	end
	for row = first, after - 1 do
		local offset = (row % hf.nz) * width
		buffer.copy(hf.map.data, offset, grassRow)
		buffer.fill(hf.ceil.data, offset, 0, width)
	end
	hf.complete, hf.horizon = first, profile
end

function J.dailySeed()
	local d = os.date("!*t")
	return d.year * 10000 + d.month * 100 + d.day
end

local function array(width, read, write)
	local mt = {}
	function mt.__index(self, key)
		if type(key) == "number" then
			if key >= 0 and key < self.length then return read(self.data, key * width) end
			return nil
		end
		return mt[key]
	end
	function mt.__newindex(self, key, value)
		if key >= 0 and key < self.length then write(self.data, key * width, value) end
	end
	function mt:fill(value, first, after)
		first, after = first or 0, after or self.length
		if value == 0 or width == 1 then
			buffer.fill(self.data, first * width, value, (after - first) * width)
		else
			for i = first, after - 1 do write(self.data, i * width, value) end
		end
		return self
	end
	function mt:set(other)
		buffer.copy(self.data, 0, other.data)
	end
	return function(source)
		local count = if type(source) == "number" then source else source.length or #source
		local data = buffer.create(count * width)
		if type(source) == "table" then
			if source.data then
				buffer.copy(data, 0, source.data)
			else
				for i, v in ipairs(source) do write(data, (i - 1) * width, v) end
			end
		end
		return setmetatable({ data = data, length = count }, mt)
	end
end

J.Float32Array = array(4, buffer.readf32, buffer.writef32)
J.Float64Array = array(8, buffer.readf64, buffer.writef64)
J.Uint16Array = array(2, buffer.readu16, buffer.writeu16)
J.Uint8Array = array(1, buffer.readu8, buffer.writeu8)

-- The cape solver makes several constraint passes over the same small arrays
-- every frame. Keep those numeric arrays unboxed, with direct indexed reads.
local dense = {}
dense.__index = dense
function dense:fill(value)
	for i = 0, self.length - 1 do self[i] = value end
	return self
end
function dense:set(source)
	table.move(source, 0, source.length - 1, 0, self)
end
function J.dense(source)
	local n = if type(source) == "number" then source else source.length or #source
	local t = table.create(n, 0)
	t[0], t.length = 0, n
	if type(source) == "table" then
		if source.length then table.move(source, 0, n - 1, 0, t)
		else table.move(source, 1, n, 0, t) end
	end
	return setmetatable(t, dense)
end

-- The client can install the exact baked fields. CLI tests can also exercise
-- the original course generators without any exported game data.
function J.bake(_field, _route)
	return false
end
return J
