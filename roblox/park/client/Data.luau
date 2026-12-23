--!native
--!optimize 2
-- Unpacks what art/world/pack.mjs wrote: zstd inside base64 inside StringValues, so nothing is uploaded.
local encoding, http = game:GetService("EncodingService"), game:GetService("HttpService")
local folder = game:GetService("ReplicatedStorage"):WaitForChild("Island")
local Data = {}
function Data.bytes(name)
	local at = folder:WaitForChild(name)
	local first = at:WaitForChild("1").Value
	local count, start = first:match("^(%d+):()")
	local list = { first:sub(start) }
	for i = 2, tonumber(count) do list[i] = at:WaitForChild(tostring(i)).Value end
	return encoding:DecompressBuffer(encoding:Base64Decode(buffer.fromstring(table.concat(list))), Enum.CompressionAlgorithm.Zstd)
end
function Data.world() return http:JSONDecode(buffer.tostring(Data.bytes("World"))) end
--- The ground, back to metres. High bytes and low bytes are apart, and each sample is a change from the last.
function Data.heights(nx, nz, into)
	local raw, n = Data.bytes("Height"), nx * nz
	for r = 0, nz - 1 do
		local last = 0
		for i = r * nx, r * nx + nx - 1 do
			local e = buffer.readu8(raw, i) * 256 + buffer.readu8(raw, n + i)
			last += if e >= 32768 then e - 65536 else e
			buffer.writef32(into, i * 4, last / 100 - 40)
		end
	end
end
return Data
