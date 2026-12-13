if not game:IsLoaded() then game.Loaded:Wait() end
game:GetService("ReplicatedStorage"):WaitForChild("Engine")
local App = require(script:WaitForChild("App"))
App.new():launch()
