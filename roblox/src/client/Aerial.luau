-- The stone keeps its baked sunlight and relief. One small shared texture
-- applies the web renderer's changing sky fill, height fog and valley mist
-- to every spire without rebuilding the geometry as the camera moves.
local look = require(game:GetService("ReplicatedStorage").Engine.config.look)
local air, city, stone = look.AERIAL, look.CITADEL_PLACEMENT, look.CITADEL
local w,h=32,56
local ceiling=1050
local Aerial={}
local image,pixels,last

local function linear(value)
	return if value<=0.04045 then value/12.92 else ((value+0.055)/1.055)^2.4
end
local function color(hex)
	return Vector3.new(linear(bit32.rshift(hex,16)/255),linear(bit32.extract(hex,8,8)/255),linear(bit32.band(hex,255)/255))
end
local function ramp(a,b,v)
	local x=math.clamp((v-a)/(b-a),0,1)
	return x*x*(3-2*x)
end
local sky={}
for i,stop in look.SKY_STOPS do sky[i]={stop[1],color(stop[2])} end
local function sample(angle)
	for i=2,#sky do
		local a,b=sky[i-1],sky[i]
		if b[1]>=angle then return a[2]:Lerp(b[2],(angle-a[1])/(b[1]-a[1])) end
	end
	return sky[#sky][2]
end
local mist=color(stone.mist)
local srgb={}
for i=0,4096 do
	local x=i/4096
	srgb[i]=math.round(255*(if x<0.0031308 then x*12.92 else 1.055*x^(1/2.4)-0.055))
end

-- Use the green channel as a continuous coordinate along the cobalt,
-- half-tone and cream ramp. The vertex tint keeps departures (warm dome
-- metal, blue recesses) from that ramp. This also works across large faces.
local pigment,reference={},{}
for i=0,255 do
	local g=i/255
	local t=math.clamp((g-0.27)/0.695,0,1)
	local r=0.154+0.846*t^1.09
	local b=0.75+0.22*math.min(t*1.57,1)-0.115*ramp(0.79,0.95,g)
	reference[i]=Color3.new(r,g,b)
end
for i=0,w-1 do
	local g=i/(w-1)
	local c=reference[math.round(g*255)]
	local mid=ramp(0.39,0.8,g)
	local sun=ramp(0.83,0.96,g)
	local ivory=ramp(0.55,0.9,g)
	pigment[i]={base=Vector3.new(linear(c.R),linear(g),linear(c.B)),
		ivory=ivory,fill=stone.shadowSkyMix*(1-mid),band=(0.47-0.17*mid)*(1-sun)+0.02*sun}
end

function Aerial.encode(col,y)
	local p=reference[math.round(col.G*255)]
	-- Dye is part of the stone. Attenuate its contribution at the foot
	-- of the town so the mist keeps its lilac tint on a cream facade.
	local relief=(0.24+0.76*ramp(0.2,2.2,y*city.scale/stone.mistH))*(if col.G<0.66 then 0.39 else 1)
	local tint=Color3.new(1+math.min(col.R/p.R-1,0)*relief,1,1+math.min(col.B/p.B-1,0)*relief)
	local uv=Vector2.new((0.5+col.G*(w-1))/w,(0.5+math.clamp(y*city.scale/ceiling,0,1)*(h-1))/h)
	return tint,uv
end

function Aerial.update(eye,origin)
	if not image then
		image=assert(game:GetService("AssetService"):CreateEditableImage({Size=Vector2.new(w,h)}))
		pixels=buffer.create(w*h*4)
	end
	local v=eye-origin
	if last and (last-v).Magnitude<8 then return end
	last=v
	local planar=math.sqrt(v.X*v.X+v.Z*v.Z)
	local highContrast=1-ramp(1050,2600,planar)
	local ec=math.exp((air.hazeH0Offset-v.Y)/air.hazeHs)
	for j=0,h-1 do
		local y=j*ceiling/(h-1)
		local dy=y-v.Y
		local d=math.sqrt(planar*planar+dy*dy)
		local elevation=math.deg(math.atan2(dy,planar))
		local behind=sample(math.max(elevation,0.5))
		local skylight=sample(math.clamp(elevation,2,35))
		local ef=math.exp((air.hazeH0Offset-y)/air.hazeHs)
		local integral=if math.abs(dy)>0.5 then air.hazeHs*(ec-ef)/dy else ec
		local depth=air.hazeBeta*d*math.max(integral,0)*ramp(air.hazeNear,air.hazeFar,d)
		local transmit=math.max(air.hazeMinTransmit,math.exp(-depth))
		local convergence=1-math.exp(-d/air.convergeDist)
		local foot=math.exp(-y/stone.mistH)*ramp(stone.mistDist[1],stone.mistDist[2],d)*stone.mistMax
		for i=0,w-1 do
			local a=pigment[i]
			local rgb=a.base:Lerp(skylight,a.fill):Lerp(behind,a.band*convergence)
			rgb=behind:Lerp(rgb,transmit):Lerp(mist,foot)
			-- The lookup includes its own sky light. Leave room in the
			-- high, shaded flutes for the live environment contribution.
			local shade=ramp(0,410,y)*(1-a.ivory)*math.exp(-depth)*highContrast
			local gain=1+0.023*a.ivory
			rgb=Vector3.new(math.min(1,rgb.X*1.055*(gain-0.60*shade)),
				math.min(1,rgb.Y*0.995*(gain-0.43*shade)),math.min(1,rgb.Z*1.04*gain))
			local r,g,b=srgb[math.round(rgb.X*4096)],srgb[math.round(rgb.Y*4096)],srgb[math.round(rgb.Z*4096)]
			buffer.writeu32(pixels,(j*w+i)*4,0xff000000+r+g*256+b*65536)
		end
	end
	image:WritePixelsBuffer(Vector2.zero,image.Size,pixels)
end

function Aerial.texture()
	if not image then Aerial.update(Vector3.zero,Vector3.new(unpack(city.pos))) end
	return Content.fromObject(image)
end

return Aerial
