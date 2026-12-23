// The save code (roblox/park/server/Save.luau) against a pretend data store: slow, busy, and shared by two servers.
// The real one only works in a published place. node roblox/tests/save.mjs
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { execFileSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..'), local = path.join(root, 'artifacts/roblox/tools/luau/luau.exe');
const luau = process.env.LUAU || (fs.existsSync(local) ? local : 'luau'), source = fs.readFileSync(path.join(root, 'roblox/park/server/Save.luau'), 'utf8');
const code = `
local CLOCK, threads = 0, {}
local os = { clock = function() return CLOCK end, time = function() return math.floor(CLOCK) + 1000 end }
local task = {}
local function step(co, ...) local good, at = coroutine.resume(co, ...); assert(good, at); if coroutine.status(co) ~= "dead" then table.insert(threads, { co = co, at = at }) end end
function task.wait(n) coroutine.yield(CLOCK + (n or 0.03)) end
function task.spawn(f, ...) step(coroutine.create(f), ...) end
local function run(till)
	while CLOCK < till do
		local best
		for i, t in threads do if not best or t.at < threads[best].at then best = i end end
		if not best or threads[best].at > till then CLOCK = till break end
		local t = table.remove(threads, best)
		CLOCK = math.max(CLOCK, t.at)
		step(t.co)
	end
end
local function deep(t) if type(t) ~= "table" then return t end local o = {} for k, v in t do o[k] = deep(v) end return o end
local DB, slow, fail, ids = {}, 0, 0, 0
local store = { UpdateAsync = function(_, key, f)
	task.wait(slow)
	if fail > 0 then fail -= 1; error("busy") end
	local new = f(deep(DB[key]))
	if new == nil then return nil end
	DB[key] = deep(new)
	return deep(new)
end }
local services = { DataStoreService = { GetDataStore = function() return store end }, RunService = { IsStudio = function() return false end }, HttpService = { GenerateGUID = function() ids += 1 return "id" .. ids end } }
local function server()
	local warn = function() end
	local game = { GetService = function(_, n) return services[n] end, BindToClose = function() end }
${source}
end
local function player(id) return { UserId = id, Parent = true } end
local function go(f) task.spawn(f) end
local function join(where, id) local p, o = player(id), {}; go(function() o.r = where.load(p) end); return p, o end
local A, B = server(), server()

for name, back in { ["another server"] = B, ["the same server"] = A } do
	local id = if back == A then 1 else 2
	local p, o = join(A, id)
	run(CLOCK + 1)
	assert(o.r.saves and o.r.data.coins == 0)
	o.r.data.coins, o.r.dirty = 50, true
	slow = 2
	go(function() A.close(p) end)
	slow = 0
	local _, again = join(back, id)
	run(CLOCK + 30)
	assert(again.r and again.r.saves and again.r.data.coins == 50, "came back to old progress on " .. name)
	print("back on " .. name .. " while the last save is still going: ok")
end
do -- one visit can never write over a later one
	local p, o = join(A, 3); run(CLOCK + 1)
	DB.u_3 = { coins = 80, lock = { by = "later", at = os.time() } }
	o.r.data.coins = 1; go(function() A.write(p) end); run(CLOCK + 1)
	assert(DB.u_3.coins == 80 and not o.r.saves); print("an old visit cannot overwrite a new one: ok")
end
do -- a server that died holding the lock
	DB.u_4 = { coins = 80, lock = { by = "dead", at = os.time() } }
	local _, o = join(B, 4); run(CLOCK + 100); assert(not o.r, "should still be waiting"); run(CLOCK + 80)
	assert(o.r and o.r.saves and o.r.data.coins == 80); print("a dead server's lock runs out: ok")
end
do -- an autosave that has to try again does not land on top of the final save
	local p, o = join(A, 5); run(CLOCK + 1)
	o.r.data.coins, fail = 100, 1; go(function() A.write(p) end)
	o.r.data.coins = 120; go(function() A.close(p) end); run(CLOCK + 30)
	assert(DB.u_5.coins == 120 and DB.u_5.lock == nil); print("the last save is the last one: ok")
end
do -- gone before the lock came free
	DB.u_6 = { coins = 7, lock = { by = "other", at = os.time() } }
	local p = join(A, 6); run(CLOCK + 2); p.Parent = nil; run(CLOCK + 30)
	assert(DB.u_6.coins == 7 and DB.u_6.lock.by == "other"); print("left while waiting, nothing touched: ok")
end
do -- an outage
	fail = 9; local p, o = join(A, 7); run(CLOCK + 60); assert(o.r and not o.r.saves)
	fail = 0; go(function() A.write(p) end); run(CLOCK + 1); assert(DB.u_7 == nil); print("an outage never writes: ok")
end
print("PASS")
`;
const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'save-')), 'save.luau'); fs.writeFileSync(file, code);
try { process.stdout.write(execFileSync(luau, [file], { encoding: 'utf8' })); } catch (e) { process.stdout.write(String(e.stdout) + String(e.stderr)); process.exitCode = 1; } finally { fs.rmSync(path.dirname(file), { recursive: true }); }
