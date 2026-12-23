-- The physics works in metres. An avatar is about 5.5 studs tall, so this makes the rider life-size.
local Units = { studs = 3.2 }
function Units.at(x, y, z) return Vector3.new(x, y, z) * Units.studs end
Units.tints = {
	red = Color3.fromRGB(255, 92, 80), orange = Color3.fromRGB(255, 146, 52), yellow = Color3.fromRGB(255, 212, 64), green = Color3.fromRGB(70, 214, 112),
	teal = Color3.fromRGB(40, 208, 192), blue = Color3.fromRGB(64, 146, 255), purple = Color3.fromRGB(162, 104, 255), pink = Color3.fromRGB(255, 122, 182),
}
Units.lines = { easy = Units.tints.green, jumps = Units.tints.orange, sky = Units.tints.purple }
-- One bike colour per player, by user id.
local order = { "red", "blue", "yellow", "green", "purple", "pink", "teal", "orange" }
function Units.bikeColor(id) return Units.tints[order[id % #order + 1]] end
return Units
