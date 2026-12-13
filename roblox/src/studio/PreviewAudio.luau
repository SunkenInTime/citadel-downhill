-- In Edit mode run require(game.ServerStorage.PreviewAudio)() once from
-- the command bar and select the included Ogg files. No cloud upload.
local storage=game:GetService("ReplicatedStorage")
local manifest=require(storage.Race.SoundBank)
local files={}
local names={}
for _,entry in manifest.samples do
	for _,path in entry.files do names[path:match("[^/]+$")]=true end
end

return function()
	assert(game:GetService("RunService"):IsEdit(),"Select the recordings before pressing Play")
	local imported=game:GetService("StudioService"):PromptImportFilesAsync({"ogg"})
	if not imported or #imported==0 then return end
	local samples=storage:FindFirstChild("LocalRecordings") or Instance.new("Folder")
	samples.Name="LocalRecordings"
	local count=0
	for _,file in imported do
		local name=file.Name
		if names[name] then
			local ref=samples:FindFirstChild(name) or Instance.new("StringValue")
			-- Retain the File for as long as Studio needs its temporary id.
			files[name]=file
			ref.Name,ref.Value=name,file:GetTemporaryId()
			ref.Parent=samples
			count+=1
		end
	end
	samples.Parent=storage
	print("Citadel • "..count.." recordings available for Play in this Studio session.")
	return count
end
