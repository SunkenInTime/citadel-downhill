// Compile the same world, cameras, coach and 120 Hz rider that ship on the web.
// Keep all target-specific changes here. Never edit an emitted ModuleScript.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import tstl from 'typescript-to-lua';

const here = path.dirname(fileURLToPath(import.meta.url));
export const root = path.resolve(here, '../..');
export const output = path.join(root, 'artifacts/roblox');
const src = path.join(root, 'src');
const inputs = [
  'app/save', 'audio/AudioEngine', 'core/events', 'sim/step', 'sim/RiderState', 'sim/parkItems', 'sim/cape/ClothSim', 'sim/testRide',
  'world/course/island', 'world/course/raceTrack', 'world/course/descent', 'world/course/yard', 'world/course/park', 'world/course/endless',
  'ui/PracticeCoach', 'ui/Hud', 'render/camera/CameraDirector', 'render/Whitebox', 'render/objects/Birds', 'render/objects/Particles',
  'config/controls', 'config/giLook', 'world/geology',
].map(name => path.join(src, name + '.ts'));

const shim = `
declare namespace PlatformJS {
  function truth<T>(this: void, x: T): x is NonNullable<T>;
  function numberOr(this: void, x: number | undefined | null, y: number): number;
  function hypot(this: void, x: number, y: number, z?: number): number;
  function slice(this: void): void;
  function finishHorizon(this: void, hf: object, first: number, after: number, profile: object): void;
  function corners(this: void, x: number, y: number, seed: number, hash: (x: number,y: number,seed: number) => number): {a:number;b:number;c:number;d:number};
  function imul(this: void, x: number, y: number): number;
  function log1p(this: void, x: number): number;
  function band(this: void, x: number, y: number): number;
  function bor(this: void, x: number, y: number): number;
  function bxor(this: void, x: number, y: number): number;
  function sar(this: void, x: number, y: number): number;
  function shr(this: void, x: number, y: number): number;
  function dailySeed(this: void): number;
  function bake(this: void, hf: object, route: string): boolean;
}
`;

function change(source, match, replacement) {
  const result = source.replace(match, replacement);
  if (result === source) throw Error('Port adapter no longer matches ' + match);
  return result;
}

// Generate the mesh and collision rows once at build time for fixed courses.
// Course objects, rail references, moving parts and checkpoints still come from
// the original builders. Endless and player edits always generate live.
function section(source, start, end) {
  const a = source.indexOf(start), b = source.indexOf(end, a + 1);
  if (a < 0 || b < 0) throw Error('Port adapter lost ' + start + ' ... ' + end);
  return source.slice(a, b);
}

function adapt(file, s) {
  switch (file) {
    case 'ui/Hud.ts': {
      s = s.replaceAll('\r\n','\n');
      const game = fs.readFileSync(path.join(src,'app/Game.ts'),'utf8').replaceAll('\r\n','\n');
      const frame = change(section(game,'  private rideFrame():','  /**'),
        'rideFrame(): RideFrame {\n    const s = this.s,', 'rideFrame(s: RiderState): RideFrame {\n    const');
      const moments = section(s, '  private showResult(', '  // ---------------------------------------------------------------- per frame')
        .replace(/    if \(e.type === 'zone'[\s\S]*?(?=    switch \(e.type\))/, '')
        .replace(/        if \(this.kind\(\) !== this.railKind\).*\n/, '');
      const hints = section(s,'    const hint = air &&','    if (railUp !==')
        .replace(/    if \(hint !== this.lastAirHint\).*\n/, '');
      return fs.readFileSync(path.join(here,'Indicator.ts'),'utf8')
        .replace('// VIEW TYPES', section(s,'const RAIL_HINT_GRINDS', 'export class Hud'))
        .replace('// INDICATOR STATE', section(s,'  private banked:', '  private shownKey'))
        .replace('// RIDE STATE', section(game,'  private ride: RideFrame', '\n'))
        .replace('// RIDE FRAME', frame)
        .replace('// MOMENTS', moments)
        .replace('// INDICATOR VIEW', change(section(s,"    const air = ride.mode === 'air'",'    this.renderTrick(view);'),
          "this.root.classList.contains('in-lab')", 'practice'))
        .replace('// HINTS', hints);
    }
    case 'app/save.ts':
      // Share the medal thresholds. Studio keeps bests in the ride
      // session and has no browser localStorage.
      return change(s, /^[\s\S]*?(?=export const DEV_BEST =)/, '');
    case 'audio/AudioEngine.ts':
      return fs.readFileSync(path.join(here,'Mix.ts'),'utf8')
        .replace('// SOURCE CONSTANTS', section(s,'export interface AudioParams','export class AudioEngine'))
        .replace('// SOURCE STATE', section(s,'  private hush','  private domHooked'))
        .replace('// SOURCE VOICES', change(section(s,'  birdFlush(','  setMuted('),
          'glide(this.bikeBus.gain, 1 - this.duck * 0.5, now, 0.1);','this.ac.duck(1 - this.duck * 0.5);'));
    case 'sim/ghost.ts':
      // Studio keeps previous runs in session memory. It does not need
      // the browser's localStorage format or a JSON parser.
      return change(s, /  serialize\(\): string[\s\S]+$/, '}');
    case 'sim/cape/ClothSim.ts':
      return change(s, "import { QUALITY } from '../../config/quality';", '')
        .replaceAll('QUALITY.cape.', 'CAPE_CLOTH.');
    case 'render/camera/CameraDirector.ts':
      return change(s, "import { PerspectiveCamera, Vector3 } from 'three/webgpu';",
        fs.readFileSync(path.join(here, 'Camera.ts'), 'utf8'));
    case 'render/Whitebox.ts': {
      const part = (start, end) => {
        const a = s.indexOf(start), b = s.indexOf(end, a + 1);
        if (a < 0 || b < 0) throw Error('Whitebox adapter lost ' + start);
        return s.slice(a, b);
      };
      return part("import type { Course }", "import { LAYER_CASTER,") +
        fs.readFileSync(path.join(here, 'Blocks.ts'), 'utf8')
          .replace('// GEOMETRY', part('  box(hex:', '  mesh(material:')) +
        part('function kicker(', 'export class Whitebox');
    }
    case 'render/objects/Particles.ts': {
      const game = fs.readFileSync(path.join(src, 'app/Game.ts'), 'utf8').replaceAll('\r\n','\n');
      const emitters = section(s,'  private wisp(p:', '  update(dt:')
        .replace('const R = Math.random;', '')
        .replaceAll('R()', 'Math.random()');
      const axis = 'const spinAxis = () => { const x=Math.random()-0.5, y=Math.random()-0.5, z=Math.random()-0.5; const k=1/Math.max(0.0001, Math.hypot(x,y,z)); return {x:x*k, y:y*k, z:z*k}; };';
      const moments = section(game,"      case 'land':\n        if (e.grade", "      case 'pump': {")
        .replace(/v\.trail\.stampLanding.*;/,'').replaceAll('v.particles.', 'this.').replaceAll('v.director.', 'director.');
      // Trails and particle bursts must use the same yawed tyre contact.
      const renderer = fs.readFileSync(path.join(src, 'render/Renderer.ts'), 'utf8').replaceAll('\r\n','\n');
      const wheel = section(game, '  private rearContact(', '  /**')
        .replace('  private rearContact(', 'export function rearContact(');
      const pressure = section(renderer, 'function grassPush(', 'function smooth(');
      const contact = section(game, '  private slideSpray(', '  private camInput(')
        .replaceAll('this.rearContact(', 'rearContact(').replaceAll('this.view.particles.', 'this.');
      // The port already has the posed wheel centres in metres. Retain the
      // source emitters, including snap thresholds and the re-grip burst.
      const rider = fs.readFileSync(path.join(src, 'render/objects/RiderView.ts'), 'utf8').replaceAll('\r\n','\n');
      let stone = section(rider, '    // ---- the rail. Only the rear tyre', '\n  }\n\n  anchor(');
      stone = change(stone, / && n\.RearWheel && n\.FrontWheel/g, '');
      stone = change(stone, /^ +const (?:down = v8\.set|(?:rear|front) = n\.\w+Wheel\.getWorldPosition).*;\n/gm, '');
      stone = change(stone, 'last.sparks = count;', '');
      stone = change(stone, '-Math.sign(railYaw) || 1', 'railYaw > 0 ? -1 : 1');
      return fs.readFileSync(path.join(here,'Spray.ts'), 'utf8')
        .replace('// TYPES', section(s,'export type ParticleKind','const UP'))
        .replace('// EMITTERS', change(emitters,/const spinAxis = .*;/,axis))
        .replace('// WISPS', section(s,'for (let n = this.wisps.length', '// ---- puffs'))
        .replace('// DUST', section(s,'for (let n = this.plumes.length', 'if (this.wisps.length === 0'))
        .replace('// MOMENTS', moments.replaceAll('this.rearContact(', 'rearContact('))
        .replace('// STONE', stone)
        .replace('// CONTACT', contact) + '\n' + wheel + 'export ' + pressure;
    }
    case 'render/objects/Birds.ts':
      s = fs.readFileSync(path.join(here, 'Flight.ts'), 'utf8') + s.slice(s.indexOf('export interface BirdFlock'));
      s = change(s, 'const LOOK = {', 'export const LOOK = {');
      s = change(s, 'function swallowGeometry()', 'export function swallowGeometry()');
      s = change(s, /  const g = new BufferGeometry[\s\S]*?(?=interface BirdSite)/, '  return { pos, part };\n}\n');
      s = change(s, /  readonly mesh: InstancedMesh;[\s\S]*?  private flocks:/,
        '  poses: number[][] = [];\n  count = 0;\n  private flocks:');
      s = change(s, /  constructor\(max[\s\S]*?  setFlocks\(/, '  constructor(private max = 300) {}\n  setFlocks(');
      s = change(s, 'const cap = this.inst.count;', 'const cap = this.max;');
      s = change(s, /    this.mesh.count = i;[\s\S]*?  private groundAt\(/, '    this.count = i;\n  }\n  private groundAt(');
      s = change(s, /    const cx = Math.cos\(rx\)[\s\S]*?ia\[io \+ 2\] = s;/,
        '    this.poses[i] = [p.x, p.y, p.z, rx, ry, rz, s, wing, fade];');
      // A skipped site is still a member of the Map. Lua nil would erase it.
      return s.replaceAll('Flight | null', 'Flight | false')
        .replaceAll(/flights.set\(([^,]+), null\)/g,'flights.set($1, false)');
    case 'ui/PracticeCoach.ts':
      return change(s, 'return action ? [action,', 'return action !== undefined ? [action,');
    case 'world/paint.ts':
    case 'world/stamps.ts':
      return change(s, 'for (let r = r0; r < r1; r++) {', 'for (let r = r0; r < r1; r++) { PlatformJS.slice();');
    case 'world/sunCeiling.ts':
      return change(s, 'for (let r = rowLo; r < rowHi; r++) {', 'for (let r = rowLo; r < rowHi; r++) { PlatformJS.slice();');
    case 'world/course/endless.ts':
      // Studio draws a continuous mesh beyond the last finished row.
      // Keep the three-row lookahead read by paintMap and one sample
      // for interpolation. Preserve the web game's rear eviction point.
      s = change(s, 'const r2 = r1 + HORIZON_ROWS;', 'const r2 = r1 + 4;');
      s = change(s, 'r2 - hf.nz + 2', 'r1 + HORIZON_ROWS - hf.nz + 2');
      s = change(s, section(s, '    const map = hf.map, ceil = hf.ceil', '    this.rowGen = r1;'),
        '    PlatformJS.finishHorizon(hf, r1, r2, hProf);\n');
      return change(s, 'for (let r = r1; r < r2; r++) {', 'for (let r = r1; r < r2; r++) { PlatformJS.slice();');
    case 'core/rng.ts':
      s = change(s, /const a = hash2\(xi, yi, seed\).*?;/, 'const {a,b,c,d} = PlatformJS.corners(xi,yi,seed,hash2);');
      return change(s, /export const dailySeed = [^;]+;/, 'export const dailySeed = () => PlatformJS.dailySeed();');
    case 'core/math.ts':
      return change(s, 'new Array(n)', '[]');
    case 'world/modules.ts':
      // table.unpack can't read the zero-based typed array's metatable.
      return change(s, 'const [, y, zTop, , y1, z1] = rail.pts;',
        'const y = rail.pts[1], zTop = rail.pts[2], y1 = rail.pts[4], z1 = rail.pts[5];');
    case 'world/course/descent.ts':
      s = change(s, 'rasterise(c, g);', "const baked = PlatformJS.bake(hf, 'Descent'); if (!baked) rasterise(c, g);");
      s = change(s, 'c.seatReport = auditSeats', 'if (!baked) c.seatReport = auditSeats');
      return change(s, 'paintMap(c, 0, hf.nz,', 'if (baked) return c; paintMap(c, 0, hf.nz,');
    case 'world/course/surfaces.ts':
      // The baked park already has the ice banks and the trenches under
      // the falling panels. Recreate the moving decks without carving it
      // twice. The yard, the editor and unbaked runs still need both steps.
      s = change(s, 'function seatSurfaces(c: Course)', 'function seatSurfaces(c: Course, baked = false)');
      s = change(s, "if (m.kind === 'ice' && m.crossSlope)", "if (!baked && m.kind === 'ice' && m.crossSlope)");
      return change(s, 'if (!pivot) {', 'if (!baked && !pivot) {');
    case 'world/course/park.ts':
      s = change(s, 'ground.rasterise(0, hf.nz);', "const baked = PlatformJS.bake(hf, 'Park'); if (!baked) ground.rasterise(0, hf.nz);");
      s = change(s, 'seatSurfaces(c);', 'seatSurfaces(c, baked);');
      return change(s, 'paintMap(c, 0, hf.nz,', 'if (baked) return c; paintMap(c, 0, hf.nz,');
    default: return s;
  }
}

const op = ts.SyntaxKind;
const bitOps = new Map([[op.AmpersandToken, 'band'], [op.BarToken, 'bor'], [op.CaretToken, 'bxor'],
  [op.CaretEqualsToken, 'bxor'], [op.GreaterThanGreaterThanToken, 'sar'],
  [op.GreaterThanGreaterThanGreaterThanToken, 'shr']]);

function translate(checker) {
  return context => {
    const f = context.factory;
    const call = (name, ...args) => f.createCallExpression(
      f.createPropertyAccessExpression(f.createIdentifier('PlatformJS'), name), undefined, args);
    const numeric = expr => {
      const type = checker.getTypeAtLocation(expr);
      return (type.isUnion() ? type.types : [type]).some(t => t.flags & ts.TypeFlags.NumberLike);
    };
    // In JS a zero is false. In Luau it is true, including the result of i % 2.
    function condition(node) {
      if (ts.isBinaryExpression(node) &&
          [op.AmpersandAmpersandToken, op.BarBarToken].includes(node.operatorToken.kind))
        return f.updateBinaryExpression(node, condition(node.left), node.operatorToken, condition(node.right));
      return numeric(node) ? call('truth', visit(node)) : visit(node);
    }
    function visit(node) {
      if (ts.isConditionalExpression(node))
        return f.updateConditionalExpression(node, condition(node.condition), node.questionToken,
          visit(node.whenTrue), node.colonToken, visit(node.whenFalse));
      if (ts.isIfStatement(node))
        return f.updateIfStatement(node, condition(node.expression), visit(node.thenStatement),
          node.elseStatement && visit(node.elseStatement));
      if (ts.isPrefixUnaryExpression(node) && node.operator === op.ExclamationToken)
        return f.updatePrefixUnaryExpression(node, condition(node.operand));
      if (ts.isBinaryExpression(node)) {
        const { left, operatorToken: token, right } = node;
        const bit = bitOps.get(token.kind);
        if (bit) {
          const value = call(bit, visit(left), visit(right));
          return token.kind === op.CaretEqualsToken ? f.createAssignment(left, value) : value;
        }
        if (token.kind === op.BarBarToken && numeric(left) && numeric(right))
          return call('numberOr', visit(left), visit(right));
        if (token.kind === op.AmpersandAmpersandToken || token.kind === op.BarBarToken)
          return f.updateBinaryExpression(node, condition(left), token,
            token.kind === op.BarBarToken && numeric(right) ? condition(right) : visit(right));
      }
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const name = node.expression.getText();
        if (['Math.hypot', 'Math.imul', 'Math.log1p'].includes(name))
          return call(node.expression.name.text, ...node.arguments.map(visit));
        // Object.keys is ordered in JS. Lua hash traversal would randomize the
        // default sandbox layout and the daily seed's phrase order.
        if (name === 'Object.keys') {
          let init = checker.getSymbolAtLocation(node.arguments[0])?.valueDeclaration?.initializer;
          while (init && ts.isAsExpression(init)) init = init.expression;
          if (!init || !ts.isObjectLiteralExpression(init)) throw Error('Unknown palette ' + node.getText());
          return f.createArrayLiteralExpression(init.properties.map(p => f.createStringLiteral(p.name.text)));
        }
      }
      return ts.visitEachChild(node, visit, context);
    }
    return visit;
  };
}

function relative(from, name) {
  let rel = path.relative(path.dirname(from), name).replaceAll('\\', '/');
  if (!rel.startsWith('.')) rel = './' + rel;
  return 'require("' + rel + '")';
}

function program(options, transform) {
  const host = ts.createCompilerHost(options);
  const read = host.readFile;
  let failure;
  host.readFile = name => {
    const s = read(name);
    if (!s || !path.resolve(name).startsWith(src + path.sep)) return s;
    const file = path.relative(src, name).replaceAll('\\', '/');
    try {
      const result = transform(file, s);
      if (result == null) throw Error('Missing adapter output for ' + file);
      return result;
    } catch (error) {
      // TypeScript catches readFile exceptions and can emit an empty script.
      failure ??= error;
      return undefined;
    }
  };
  const result = ts.createProgram(inputs, options, host);
  if (failure) throw failure;
  return result;
}

export function compile(out = path.join(output, 'generated/Engine')) {
  const options = {
    rootDir: src, outDir: out, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler, skipLibCheck: true, strict: true, types: [],
    // Use the common 5.1 subset. The experimental native Luau emitter
    // hoists ternary side effects and skips indexed increments on continue.
    luaTarget: tstl.LuaTarget.Lua51, luaLibImport: tstl.LuaLibImportKind.RequireMinimal,
    noHeader: true, removeComments: true,
  };
  const original = program(options, (file, s) => adapt(file, s) + shim);
  const rewrite = translate(original.getTypeChecker());
  const printer = ts.createPrinter();
  const adapted = new Map();
  for (const file of original.getSourceFiles()) {
    if (file.isDeclarationFile) continue;
    const tree = ts.transform(file, [rewrite]);
    const key = path.relative(src, file.fileName).replaceAll('\\', '/');
    adapted.set(key, printer.printFile(tree.transformed[0]));
    tree.dispose();
  }
  const luau = program(options, file => adapted.get(file));
  const files = [];
  const result = new tstl.Transpiler().emit({ program: luau,
    writeFile(file, code) {
      // Windows resolves "Course" and "course" to the same module path.
      files.push([file.replace(/Course\.lua$/, 'Track.lua').replace(/\.lua$/, '.luau'),
        code.replaceAll('"world.Course"', '"world.Track"')]);
    },
  });
  const diag = [...ts.getPreEmitDiagnostics(luau), ...result.diagnostics];
  if (diag.length) throw Error(ts.formatDiagnostics(diag, {
    getCanonicalFileName: s => s, getCurrentDirectory: () => root, getNewLine: () => '\n',
  }));
  fs.mkdirSync(out, { recursive: true });
  fs.copyFileSync(path.join(here, 'Compat.luau'), path.join(out, 'Compat.luau'));
  for (const [file, code] of files) {
    const array = file.endsWith('ClothSim.luau') ? 'PlatformJS.dense(' : 'PlatformJS.$1(';
    const source = code.replace(/require\("([.\w]+)"\)/g, (_, name) => relative(file, path.join(out, ...name.split('.'))))
      .replace(/((?:Float32|Uint8|Uint16)Array):from\(/g, array)
      .replace(/__TS__New\(((?:Float32|Float64|Int32|Uint8|Uint16)Array), /g, array);
    const lib = source.includes('PlatformJS.') ? 'local PlatformJS = ' + relative(file, path.join(out, 'Compat')) + '\n' : '';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '--!optimize 2\n' + lib + source);
  }
  console.log('Compiled', files.length, 'shared modules');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) compile();
