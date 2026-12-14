--!native
--!optimize 2
-- The web shaders use value noise, not Perlin. Sample it on the grass lattice
-- and interpolate a stand at a time instead of running a shader per vertex.
local look = require(game:GetService("ReplicatedStorage").Engine.config.look)
local config,bank = look.MEADOW,look.EMBANK
local acrossSun = look.SUN_DIR[3]/look.SUN_DIR[1]
local MeadowLight = {}
local wind = vector.normalize(vector.create(config.windDir[1],config.windDir[2],0))
local salt = vector.create(127.1,311.7,0)

local function smooth(a,b,x)
	local f = math.clamp((x-a)/(b-a),0,1)
	return f*f*(3-2*f)
end

local function hash(x,z)
	-- Round at the dot product like the float32 expression in tsl/noise.
	local k = math.sin(vector.dot(vector.create(x,z,0),salt))*43758.5453123
	return k-math.floor(k)
end

local function noise(x,z)
	local i,j = math.floor(x),math.floor(z)
	local u,v = x-i,z-j
	u,v = u*u*(3-2*u),v*v*(3-2*v)
	local a,b = hash(i,j),hash(i,j+1)
	local left = a+(hash(i+1,j)-a)*u
	local right = b+(hash(i+1,j+1)-b)*u
	return left+(right-left)*v
end

local function fbm(x,z)
	return noise(x,z)*0.65+noise(x*2.13+23.7,z*2.13+23.7)*0.35
end

-- The upper bank below the cliff catches a narrow strip of afternoon
-- sun. Match the edge and spurs in objects/Terrain, including open hills.
function MeadowLight.spur(x,z,wall,cover)
	local d=x-wall
	if d<=8 then return 0 end
	local along=z-x*acrossSun
	local sky=noise(along/23+8.3,2.6)
	local spur=smooth(0.55,0.78,noise(along/11,3.7))
	local edge=bank.shadeFrom+(sky-0.5)*bank.wander-spur*bank.tongue
	local strength=bank.openHill+(1-bank.openHill)*smooth(4,9,cover)
	return smooth(edge-bank.feather,edge+bank.feather,d)*0.97*strength
end

function MeadowLight.tone(x,z,t)
	local qx,qz = wind.X*t,wind.Y*t
	local a,b = config.dappleDrift[1],config.dappleDrift[2]
	local big = fbm((x-qx*a)/29+5.3,(z-qz*a)/47+1.9)
	local sun = fbm((x-qx*b)/23+21.7,(z-qz*b)/39+8.3)
	local mid = noise(x/14+13.1,z/14+7.7)
	local fine = noise(x/5.5+3.7,z/5.5+9.1)
	local value = big*0.46+mid*0.34+fine*0.20
	return smooth(0.32,0.57,value),smooth(0.44,0.64,(value+sun)*0.5)
end

-- Travelling glints on bent grass tips from windBand. The fast ripple
-- shares the crest's direction but breaks it into shorter runs.
function MeadowLight.gust(x,z,t)
	local along = x*wind.X + z*wind.Y - t*config.windSpeed
	local across = -x*wind.Y + z*wind.X
	local a,b = along/config.swell[1], across/config.swell[2]
	local roller = noise(a,b)
	local ripple = noise(a/0.42+9.1,b*2+3.3)
	return smooth(0.5,0.88,roller*0.7+ripple*0.3)*config.gustGain
end

function MeadowLight.mottle(x,z)
	local u,v = x/config.mottleScale,z/config.mottleScale
	local a = noise(u+41.3,v+8.9)
	local b = noise(u/0.42+3.7,v/0.42+27.1)
	local raw = smooth(0.25,0.75,a*0.62+b*0.38)
	return config.mottle[1]+(config.mottle[2]-config.mottle[1])*raw
end

-- flowerDrift, bloomRaw and bloomIn from src/render/tsl/wind.ts.
-- The original shader groups the violet flowers into drifts.
function MeadowLight.violet(x,z)
	return smooth(0.54,0.66,noise(x/8,z/13))
end

function MeadowLight.bloom(x,z,density)
	local along = x*wind.X+z*wind.Y
	local across = -x*wind.Y+z*wind.X
	local warp = (noise(x/31+4.2,z/31+8.8)-0.5)*22
	local d = fbm((across+warp)/17+17.3,along/43+4.9)
	local knot = noise(x/3.7+1.7,z/3.7+6.1)
	local drift = smooth(config.driftCut[1],config.driftCut[2],d+(knot-0.5)*0.12)
	local a = x+(noise(x/3.1+7.9,z/3.1+21.3)-0.5)*1.8
	local b = z+(noise(x/3.1+33.2,z/3.1+4.6)-0.5)*1.8
	local q = config.bloomScale
	local raw = noise(a/q+14.6,b/q+2.9)*0.62 + noise(a/(q*0.37)+5.3,b/(q*0.37)+61.7)*0.38
	local p = (config.flowerScatter+(config.flowerDrift-config.flowerScatter)*drift)
		*(math.min(density*1.5,1)*0.35+0.65)
	local cut = 0.5+(0.5-p)*config.bloomSpread
	local fill = smooth(cut-0.07,cut+0.05,raw)*config.bloomFill
	-- The broad gate in driftHeart leaves open, green ground between
	-- the densest parts of the drift. It is constant for this root.
	local g = config.heartGateScale
	local gate = smooth(config.heartGate[1],config.heartGate[2],noise(x/g+31.7,z/g+12.9))
	if gate==0 then return fill,0 end
	local shape = noise(x/3+5.5,z/3+12.3)*0.55 + noise(x/1.15+8.1,z/1.15+3.3)*0.3
		+ noise(x/0.42+1.9,z/0.42+7.4)*0.15
	local pocket = config.driftPocketCut
	local edge = pocket[1]+(pocket[2]-pocket[1])*drift
	return fill,gate*smooth(config.heartCut[1],config.heartCut[2],shape-edge)
end

return MeadowLight
