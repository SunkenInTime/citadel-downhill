-- The simulation, camera director, mesh data and multiplayer poses all
-- stay in metres. Convert once where they meet the Roblox renderer.
-- The 3.65 km sky needs to fit inside the 500 stud minimum draw distance
-- with room to spare, even after automatic quality drops mid-run.
local Units = { studs = 1 / 8 }

-- Only the translation changes. Using a common scale keeps depth order
-- between the bike, the streamable course and the distant terrain.
function Units.frame(cf) return cf + cf.Position * (Units.studs - 1) end

function Units.metres(cf) return cf + cf.Position * (1 / Units.studs - 1) end

return table.freeze(Units)
