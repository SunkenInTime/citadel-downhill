--!native
--!optimize 2
-- Byte-exact course fields. See build/data.mjs for the file format.
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local encoding = game:GetService("EncodingService")
local data = ReplicatedStorage:WaitForChild("Data")
local Data = {}

function Data.read(name)
	local asset = data:WaitForChild(name)
	local first = asset:WaitForChild("1").Value
	local count, start = first:match("^(%d+):()")
	local size = assert(tonumber(count), "Missing asset header for " .. name)
	local strings = table.create(size)
	strings[1] = first:sub(start)
	-- Replication order is not guaranteed. Never decode a partial payload.
	for i = 2, size do
		strings[i] = asset:WaitForChild(tostring(i)).Value
	end
	local bytes = encoding:Base64Decode(buffer.fromstring(table.concat(strings)))
	return encoding:DecompressBuffer(bytes, Enum.CompressionAlgorithm.Zstd)
end

local function unpackHeight(array, bytes)
	local data = array.data
	local n = buffer.len(data) / 4
	assert(buffer.len(bytes) == 4 * n, "Corrupt field")
	for k = 0, 3 do
		local off = n * k
		for i = 0, n - 1 do
			buffer.writeu8(data, 4 * i + k, buffer.readu8(bytes, off + i))
		end
	end
end

function Data.bake(field, route)
	for _, channel in { "h", "map", "ceil" } do
		local bytes = Data.read(route .. channel)
		if channel == "h" then
			unpackHeight(field.h, bytes)
		else
			local dest = field[channel].data
			assert(buffer.len(bytes) == buffer.len(dest), "Corrupt " .. channel .. " field")
			buffer.copy(dest, 0, bytes)
		end
		task.wait()
	end
	if route == "Descent" then
		field.sun = Data.read("SunCoverage")
		field.inset = Data.read("ValleyInset")
		assert(buffer.len(field.sun) == field.nx * field.nz, "Corrupt sunlight field")
	end
	return true
end
return Data
