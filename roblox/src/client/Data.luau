-- Byte-exact course fields. See build/data.mjs for the file format.
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local encoding = game:GetService("EncodingService")
local data = ReplicatedStorage:WaitForChild("Data")
local Data = {}

function Data.read(name)
	local children = data:WaitForChild(name):GetChildren()
	local strings = table.create(#children)
	for _, child in children do strings[tonumber(child.Name)] = child.Value end
	local bytes = encoding:Base64Decode(buffer.fromstring(table.concat(strings)))
	return encoding:DecompressBuffer(bytes, Enum.CompressionAlgorithm.Zstd)
end

local function unpackField(array, bytes)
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
		unpackField(field[channel], Data.read(route .. channel))
		task.wait()
	end
	return true
end
return Data
