-- Poses a whole R15 avatar through its own joints: pelvis, spine, neck, then arms and legs that reach
-- for a grip or a pedal. Works for any proportions, because every length is read off the avatar.
-- (R15 joints are AnimationConstraints, or Motor6Ds on older rigs. Both are driven by Transform.)
local Body = {}
Body.__index = Body
local ID = CFrame.identity
local LIMBS = {
	LeftHand = { "LeftShoulder", "LeftElbow", "LeftWrist", arm = true }, RightHand = { "RightShoulder", "RightElbow", "RightWrist", arm = true },
	LeftFoot = { "LeftHip", "LeftKnee", "LeftAnkle" }, RightFoot = { "RightHip", "RightKnee", "RightAnkle" },
}

function Body.new(character)
	local self = setmetatable({ character = character, joints = {}, at = {} }, Body)
	for _, d in character:GetDescendants() do
		if (d:IsA("AnimationConstraint") or d:IsA("Motor6D")) and d:FindFirstAncestorWhichIsA("Accessory") == nil then self.joints[d.Name] = d end
	end
	for _, name in { "Root", "Waist", "Neck" } do if not self.joints[name] then return nil end end
	for _, l in LIMBS do for i = 1, 3 do if not self.joints[l[i]] then return nil end end end
	self.root = character:FindFirstChild("HumanoidRootPart")
	self:measure()
	return self
end

--- Where each joint sits on the two parts it holds. Again whenever the avatar may have changed shape.
function Body:measure()
	local at = self.at
	for name, j in self.joints do
		if j:IsA("Motor6D") then at[name] = { j.C0, j.C1 }
		elseif j.Attachment0 and j.Attachment1 then at[name] = { j.Attachment0.CFrame, j.Attachment1.CFrame } end
	end
	local function span(a, b) return at[b][1].Position - at[a][2].Position end
	self.bones = {}
	for limb, l in LIMBS do
		self.bones[limb] = { upper = span(l[1], l[2]), lower = span(l[2], l[3]) }
	end
	-- From the hips up to the shoulders and to the eyes: what a pose has to work with.
	self.leg = self.bones.LeftFoot.upper.Magnitude + self.bones.LeftFoot.lower.Magnitude
	self.arm = self.bones.LeftHand.upper.Magnitude + self.bones.LeftHand.lower.Magnitude
	self.torso = (at.Waist[1].Position - at.LeftHip[1].Position).Y + (at.LeftShoulder[1].Position - at.Waist[2].Position).Y
	local foot = self.character:FindFirstChild("LeftFoot")
	-- The ankle stands this far above the sole.
	self.sole = if foot then at.LeftAnkle[2].Position.Y + foot.Size.Y / 2 else 0.25
	self.count = 0
end

-- A frame with -Y along `along` and X as near `side` as it can be.
local function basis(along, side)
	local y = -along.Unit
	local x = side - y * side:Dot(y)
	x = if x.Magnitude < 1e-4 then y:Cross(Vector3.zAxis).Unit else x.Unit
	return CFrame.fromMatrix(Vector3.zero, x, y, x:Cross(y))
end

--- Two bones from `start` to `goal`, bending toward `pole`. Returns both rotations and where the end came to.
local function reach(bone, start, goal, pole, arm)
	local a, b = bone.upper.Magnitude, bone.lower.Magnitude
	local to = goal - start
	local d = math.clamp(to.Magnitude, math.abs(a - b) + 0.02, (a + b) * 0.995)
	local dir = if to.Magnitude < 1e-4 then -Vector3.yAxis else to.Unit
	local out = pole - dir * pole:Dot(dir)
	out = if out.Magnitude < 1e-4 then Vector3.xAxis else out.Unit
	local along = (a * a - b * b + d * d) / (2 * d)
	local joint = start + dir * along + out * math.sqrt(math.max(0, a * a - along * along))
	local finish = start + dir * d
	-- Knees and elbows are hinges: both bones share the axis they bend round.
	local hinge = if arm then out:Cross(dir) else dir:Cross(out)
	local upper = basis(joint - start, hinge) * basis(bone.upper, Vector3.xAxis):Inverse()
	local lower = basis(finish - joint, hinge) * basis(bone.lower, Vector3.xAxis):Inverse()
	return upper, lower, finish
end

--- `pose`, all in the bike's own frame `base`, in studs:
---   pelvis  CFrame of the hips' centre      spine  rotation of the chest on the pelvis
---   head    rotation of the head in the bike's frame
---   LeftHand, RightHand, LeftFoot, RightFoot = { at = wrist or ankle, pole = bend this way, turn = rotation of hand or foot }
function Body:pose(base, pose)
	self.count += 1
	if self.count > 90 then self:measure() end
	local at, set = self.at, {}
	local function child(parent, name, transform) return parent * at[name][1] * transform * at[name][2]:Inverse() end
	-- The root carries the hips, so nothing has to move at the Root joint.
	local hipLine = (at.LeftHip[1].Position + at.RightHip[1].Position) / 2
	local lower = pose.pelvis * CFrame.new(-hipLine)
	local root = lower * at.Root[2] * at.Root[1]:Inverse()
	set.Root, set.Waist = ID, pose.spine
	local upper = child(lower, "Waist", pose.spine)
	set.Neck = (upper * at.Neck[1]).Rotation:Inverse() * pose.head
	for limb, names in LIMBS do
		local goal, holder = pose[limb], if names.arm then upper else lower
		local from = holder * at[names[1]][1]
		local r1, r2, finish = reach(self.bones[limb], from.Position, goal.at, goal.pole, names.arm)
		set[names[1]] = from.Rotation:Inverse() * r1
		set[names[2]] = r1:Inverse() * r2
		set[names[3]] = r2:Inverse() * (if goal.turn then goal.turn else r2)
		goal.finish = finish
	end
	self.set = set
	self.root.CFrame = base * root
end

--- Hand the pose to the joints. Call in PreSimulation, after any animation has had its say.
function Body:apply()
	if not self.set then return end
	for name, t in self.set do self.joints[name].Transform = t end
end

return Body
