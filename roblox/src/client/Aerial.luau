-- EditableImage holds a tiny transfer function for the already lit stone.
-- Its axes are pre-fog brightness and height. Updating it moves the air
-- around the original geometry without rewriting the city's vertices.
local look = require(game:GetService("ReplicatedStorage").Engine.config.look)
local air, city = look.AERIAL, look.CITADEL_PLACEMENT
local size = 48
local white = Color3.new(1,1,1)
local cool = Color3.fromRGB(94,135,177)
local Aerial = {}
local ceiling = 740
local image, pixels, last

function Aerial.encode(color,y)
	local tone = math.clamp((math.max(color.R,color.G*0.86,color.B*0.39)-0.32)/0.66,0,1)
	local gain = cool:Lerp(white,tone)
	local tinted = Color3.new(math.min(color.R/gain.R,1),math.min(color.G/gain.G,1),math.min(color.B/gain.B,1))
	local uv = Vector2.new(0.5+tone*(size-1),0.5+math.clamp(y*city.scale/ceiling,0,1)*(size-1))/size
	return tinted,uv
end

-- Same height integral as render/tsl/aerial. The altitude of the air column
-- follows the moving Citadel in Endless.
function Aerial.update(eye,origin)
	if not image then
		image=assert(game:GetService("AssetService"):CreateEditableImage({Size=Vector2.new(size,size)}))
		pixels=buffer.create(size*size*4)
	end
	local relative=eye-origin
	if last and (last-relative).Magnitude<7 then return end
	last=relative
	local dist=relative.Magnitude
	local fade=math.clamp((dist-air.hazeNear)/(air.hazeFar-air.hazeNear),0,1)
	local density=air.hazeBeta*dist*fade*fade*(3-2*fade)
	local ec=math.exp((air.hazeH0Offset-relative.Y)/air.hazeHs)
	local veil=math.clamp((dist-1050)/2450,0,1)
	for j=0,size-1 do
		local h=j*ceiling/(size-1)
		local dy=h-relative.Y
		local ef=math.exp((air.hazeH0Offset-h)/air.hazeHs)
		local integral=if math.abs(dy)>0.5 then air.hazeHs*(ec-ef)/dy else ec
		local transmit=math.max(math.exp(-density*math.max(integral,0)),air.hazeMinTransmit)
		local haze=math.clamp(0.76*(1-transmit)+veil*(0.255+0.46*math.exp(-h/260)),0,1)
		for i=0,size-1 do
			local factor=cool:Lerp(white,i/(size-1)):Lerp(white,haze)
			local o=4*(j*size+i)
			buffer.writeu32(pixels,o,0xff000000+math.round(factor.R*255)+math.round(factor.G*255)*256+math.round(factor.B*255)*65536)
		end
	end
	image:WritePixelsBuffer(Vector2.zero,image.Size,pixels)
end

function Aerial.texture()
	if not image then Aerial.update(Vector3.zero,Vector3.new(unpack(city.pos))) end
	return Content.fromObject(image)
end

return Aerial
