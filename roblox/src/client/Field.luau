--!native
--!optimize 2
-- Buffer views of src/world/Heightfield.ts. Physics still uses the emitted
-- Heightfield. Scenery reads the same bytes without an array adapter per cell.
local Field = {}

function Field.height(hf,data,x,z)
	local nx,nz,step = hf.nx,hf.nz,hf.cell
	local cx = (x-hf.x0)/step
	local u = math.clamp(cx,0,nx-1.001)
	local v = math.clamp((hf.z0-z)/step,hf.rowLo,hf.rowHi-1.001)
	local i,j = math.floor(u),math.floor(v)
	u,v = u-i,v-j
	local a = ((j%nz)*nx+i)*4
	local b = (((j+1)%nz)*nx+i)*4
	local h00,h11 = buffer.readf32(data,a),buffer.readf32(data,b+4)
	local h = if u>=v then h00+(u-v)*(buffer.readf32(data,a+4)-h00)+v*(h11-h00)
		else h00+(v-u)*(buffer.readf32(data,b)-h00)+u*(h11-h00)
	return h+math.min(cx,0)*step*0.035
end

function Field.map(hf,data,x,z,ch)
	local u = math.clamp(math.floor((x-hf.x0)/hf.cell+0.5),0,hf.nx-1)
	local v = math.floor(math.clamp((hf.z0-z)/hf.cell,hf.rowLo,hf.rowHi-1.001)+0.5)
	return buffer.readu8(data,(v%hf.nz*hf.nx+u)*4+ch)/255
end

return Field