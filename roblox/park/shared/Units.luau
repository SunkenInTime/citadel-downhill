-- The physics works in metres. An avatar is about 5.5 studs tall, so this makes the rider life-size.
local Units = { studs = 3.2 }
function Units.at(x, y, z) return Vector3.new(x, y, z) * Units.studs end
Units.colors = {
	hub = Color3.fromRGB(255, 184, 28),
	easy = Color3.fromRGB(52, 184, 84),
	jumps = Color3.fromRGB(28, 122, 235),
	sky = Color3.fromRGB(168, 70, 230),
	plaza = Color3.fromRGB(255, 120, 60),
}
-- One bike colour per player, by user id.
Units.bikes = {
	Color3.fromRGB(255, 70, 70), Color3.fromRGB(40, 150, 255), Color3.fromRGB(255, 190, 30), Color3.fromRGB(60, 210, 110),
	Color3.fromRGB(190, 90, 255), Color3.fromRGB(255, 110, 200), Color3.fromRGB(30, 215, 215), Color3.fromRGB(255, 135, 40),
}
function Units.bikeColor(id) return Units.bikes[id % #Units.bikes + 1] end
return Units
