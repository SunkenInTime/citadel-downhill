// Game state machine (Boot, Title, Run, Finish, Results) with a fixed 120 Hz sim and an
// interpolated render. Render, audio and UI read snapshots and events; they never write sim state.
import { Vector3, Matrix4, Box3, type Mesh, type Material, type Texture } from 'three/webgpu';
import { DT, PHYS, TITLE_VISTA, DRIFT, GRIND } from '../config/tuning';
import { HUD_COLORS } from '../config/look';
import { EventBus, type GameEvent } from '../core/events';
import { ParkMenu } from '../ui/ParkMenu';
import { runLength } from '../world/course/park';
import { yardEnd } from '../world/course/yard';
import { Practice } from './Practice';
import { Race } from './Race';
import { RACE } from '../world/course/race';
import { bankLine } from '../sim/flow';
import { resetItems, stepItems } from '../sim/parkItems';
import { buildDescent } from '../world/course/descent';
import { EndlessGenerator, endlessBaseY } from '../world/course/endless';
import type { Course } from '../world/Course';
import {
  createRiderState, emptyInput, emptySnapshot, snapshot, lerpSnapshot, type RiderState, type RiderSnapshot, type InputFrame,
} from '../sim/RiderState';
import { keepOnTrack, rescue } from '../sim/raceRules';
import { step, createSimContext, type SimContext, type GameMode as SimMode } from '../sim/step';
import { GhostTrack } from '../sim/ghost';
import { testRide } from '../sim/testRide';
import { spinName } from '../sim/tricks';
import { Input, type InputSource } from '../input/Input';
import { GameView } from '../render/Renderer';
import { loadModels, type Models } from '../render/assets';
import { loadPineImpostor } from '../render/objects/PineForest';
import { AudioEngine } from '../audio/AudioEngine';
import { Hud, fmt, PILL_CALLOUTS, type ModeId, type RideFrame } from '../ui/Hud';
import { load as loadSave, save as writeSave, medalFor, type SaveData } from './save';
import { telemetry, recordFrame, resetFrameWindow } from '../debug/telemetry';
import { CITADEL_PLACEMENT } from '../config/look';
import { setupShot } from '../debug/shots';
import type { Perch } from '../render/objects/Birds';

/** A race rides under the practice park's rules: trick boosts, wide rails and survivable landings. */
type GameMode = SimMode | 'race';
type State = 'boot' | 'title' | 'run' | 'results' | 'stations';

export class Game {
  readonly ev = new EventBus();
  readonly input = new Input();
  readonly audio = new AudioEngine();
  view!: GameView;
  hud: Hud;
  private parkMenu: ParkMenu;
  private practice = new Practice(new URLSearchParams(location.search));
  private race!: Race;
  private offT = 0;
  private dev?: GPUDevice;
  private waiting = false;
  private noCitadel = new Vector3();
  state: State = 'boot';
  mode: GameMode = 'timeAttack';
  descent!: Course;
  course!: Course;
  models: Models = {};
  s!: RiderState;
  ctx!: SimContext;
  private prevSnap: RiderSnapshot = emptySnapshot();
  private curSnap: RiderSnapshot = emptySnapshot();
  private drawSnap: RiderSnapshot = emptySnapshot();
  private inp: InputFrame = emptyInput();
  private acc = 0;
  private last = 0;
  private time = 0;
  private ghostRec = new GhostTrack();
  private ghostPB: GhostTrack | null = null;
  private saveData: SaveData = loadSave();
  private firstRun = true;
  private classic = false;
  private promptT = 0;
  private usedHeavy = false;
  /** The bike only moves when the player pedals: prompt W until they do. */
  private usedPedal = false;
  private prevVy = 0;
  private vAccel = 0;
  private landedPop = 0;
  private shot: string | null = null;
  private frozen = false;
  /** Fractional rooster-tail particles carried between frames. */
  private sprayAcc = 0;
  private anchorV = new Vector3();

  /** Verification stills: posed air around the rider for the cape (see debug/shots). */
  shotAir: readonly [number, number, number] | null = null;
  private capeReset = true;
  private mountainZ = 0;
  private startState!: RiderState;
  /**
   * The Citadel's static sun map as last drawn, and where the Citadel stood then. Endless slides the
   * Citadel along the horizon; its shadow map slides with it (a pure translation of the light
   * camera), so the stone never reads a map drawn for another position. Read against a stale map,
   * every face fell into its own shadow and converged on the sky, leaving only slivers of lit edge.
   */
  private citBake: { pos: Vector3; matrix: Matrix4; camPos: Vector3; center: Vector3 } | null = null;
  private citShift = new Matrix4();
  /** Height of each perch-carrying kit piece's top above its origin (unit scale), from the loaded models. */
  private perchTop: Partial<Record<'gate' | 'turretL' | 'turretLB', number>> = {};
  private perchCache: { src: unknown; n: number; out: Perch[] } = { src: null, n: -1, out: [] };
  /** What the HUD's trick indicator reads each frame (reused, never reallocated). */
  private ride: RideFrame = { mode: 'ground', airT: 0, speed: 0, chain: [], live: -1, manual: false, drift: -1, driftStage: 0, lineOpen: false, mult: 1, rail: -1, railStage: 0 };

  constructor(readonly canvas: HTMLCanvasElement, hudRoot: HTMLElement) {
    this.hud = new Hud(hudRoot, this.input);
    this.parkMenu = new ParkMenu(hudRoot, this.practice, {
      ride: () => this.beginRun('park'),
      leave: () => this.toTitle(),
      pause: paused => {
        this.state = paused ? 'stations' : 'run';
        telemetry.state = this.state;
        this.hud.touch.setLive(!paused);
        this.input.clearEdges();
      },
      retry: () => this.restart(),
      preview: (plot, speed, index) => {
        const yard = this.practice.preview(plot, index);
        const { path, jump } = testRide(yard, speed, this.ctx.pure);
        const last = this.practice.lastRide.get(index);
        this.view.preview(yard, path, last);
        return { jump, last: !!last };
      },
      framePreview: panel => this.view.framePreview(panel),
    });
    this.race = new Race(hudRoot, () => this.toTitle());
    this.race.onGrid = () => {
      this.course = this.race.course();
      this.newRun('race', false);
      this.s.started = true;
      this.view.director.reset(this.camInput(0));
      this.hud.flashWipe();
    };
    this.race.onBeep = go => this.audio.ui(go ? 'transition' : 'hover');
    addEventListener('keydown', e => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if (this.state !== 'run' || this.mode !== 'park') return;
      if (e.code === 'BracketLeft' || e.code === 'BracketRight') this.parkMenu.skip(e.code === 'BracketLeft' ? -1 : 1);
      if (e.code === 'KeyM') this.parkMenu.open('yard');
      if (e.code === 'KeyB') this.parkMenu.open('edit');
      if (e.code === 'KeyT') this.parkMenu.toggleSlow();
    });
    // Tab or ? brings the quick-controls strip back (or puts it away) at any point in a run
    addEventListener('keydown', (e) => {
      if (e.code === 'Enter' && this.state === 'title') e.preventDefault();
      if (this.state === 'stations' || (e.code !== 'Tab' && e.key !== '?')) return;
      e.preventDefault();
      if (!e.repeat && this.state === 'run') this.hud.toggleKeys();
      if (!e.repeat && this.state === 'title' && telemetry.ready) this.hud.toggleGuide();
    });
    for (const [k, v] of Object.entries({ '--hud-text': HUD_COLORS.text, '--hud-shadow': HUD_COLORS.shadow, '--hud-track': HUD_COLORS.hairlineTrack, '--hud-lilac': HUD_COLORS.accentLilac })) {
      document.documentElement.style.setProperty(k, v);
    }
    this.classic = this.saveData.settings.classicCam;
    const params = new URLSearchParams(location.search);
    this.shot = params.get('shot');
    this.ev.on((e) => this.onEvent(e));
  }

  async boot() {
    const t0 = performance.now();
    const linked = new URLSearchParams(location.search).has('park') && !this.shot;
    // An invite link goes straight to the race. The Descent is built if the rider ever asks for it.
    const invite = linked || this.shot ? null : Race.linked();
    const loading = linked ? 'Loading bike…' : invite ? 'Loading the race…' : 'loading the mountain…';
    this.hud.setLoading(loading);
    const [course, loaded, pines] = await Promise.all([
      new Promise<Course>((res) => setTimeout(() => res(linked ? this.practice.course() : invite ? this.race.course() : buildDescent()), 0)),
      loadModels((d, n) => this.hud.setLoading(`${loading} ${d}/${n}`), linked),
      linked ? null : loadPineImpostor(),
    ]);
    this.hud.setLoading(linked ? 'Preparing sandbox…' : 'Lighting the valley…');
    this.course = course;
    if (!linked && !invite) this.descent = course;
    this.models = loaded.models;
    for (const id of ['gate', 'turretL', 'turretLB'] as const) {
      const g = this.models[id];
      if (g) this.perchTop[id] = new Box3().setFromObject(g.scene).max.y;
    }
    // Snapshot unused PBR slots (roughness/metalness/AO/emissive maps) across all GLBs before
    // view.init replaces materials on rider/citadel scenes, while keeping every live map/normalMap intact.
    const liveTex = new Set<Texture>();
    const liveImg = new Set<unknown>();
    const unusedCandidates = new Set<Texture>();
    const unusedMats = new Set<Material>();
    for (const [id, gltf] of Object.entries(this.models)) {
      if (!gltf) continue;
      const isRampart = id === 'wall' || id === 'wallB' || id === 'wallC' || id === 'turretL' || id === 'turretLB' || id === 'turretS';
      gltf.scene.traverse((o) => {
        const m = o as Mesh;
        if (!m.isMesh) return;
        const mats = Array.isArray(m.material) ? m.material : [m.material];
        for (const mat of mats) {
          if (!mat) continue;
          unusedMats.add(mat);
          const s = mat as unknown as {
            map?: Texture | null; normalMap?: Texture | null; roughnessMap?: Texture | null;
            metalnessMap?: Texture | null; aoMap?: Texture | null; emissiveMap?: Texture | null;
          };
          const dropMoss = isRampart && mat.name === 'Fortress_Moss';
          for (const t of [s.map, s.normalMap]) {
            if (!t) continue;
            if (dropMoss) unusedCandidates.add(t);
            else {
              liveTex.add(t);
              if (t.image) liveImg.add(t.image);
            }
          }
          for (const t of [s.roughnessMap, s.metalnessMap, s.aoMap, s.emissiveMap]) {
            if (t) unusedCandidates.add(t);
          }
        }
      });
    }
    telemetry.assetErrors = loaded.errors;
    this.view = new GameView(this.canvas, linked);
    await this.view.init(course, this.models, pines, linked);
    // Release unused GLB textures, replaced GLB PBR materials, and all GLTF containers/parsers now that
    // the scene holds only the live geometries, node materials and active textures.
    for (const t of unusedCandidates) {
      if (liveTex.has(t)) continue;
      t.dispose();
      if (typeof ImageBitmap !== 'undefined' && t.image instanceof ImageBitmap && !liveImg.has(t.image) && t.image.width > 0) {
        t.image.close();
      }
    }
    for (const mat of unusedMats) mat.dispose();
    this.models = {};
    if (linked) this.view.setPractice(course, this.practice.spots);
    telemetry.backend = this.view.isWebGPU ? 'webgpu' : 'webgl2-fallback';
    const dev = this.dev = (this.view.renderer.backend as unknown as { device?: GPUDevice }).device;
    dev?.addEventListener?.('uncapturederror', (e: Event) => {
      telemetry.errors.push('webgpu: ' + ((e as GPUUncapturedErrorEvent).error?.message ?? 'unknown'));
    });
    if (invite) this.view.setRace(course);
    this.mode = linked ? 'park' : invite ? 'race' : 'timeAttack';
    this.newRun(this.mode, true);
    telemetry.state = 'title';
    console.info(`[citadel] boot ${Math.round(performance.now() - t0)} ms, backend ${telemetry.backend}`);

    if (linked) {
      this.state = 'stations';
      this.hud.showTitle(false);
      this.view.director.reset(this.camInput(0));
    } else if (invite) {
      this.state = 'run';
      this.firstRun = false;
      this.hud.showTitle(false);
      this.view.director.opening = 1;
      this.view.director.reset(this.camInput(0));
    } else if (this.shot) {
      this.state = 'run';
      this.hud.showTitle(false);
      setupShot(this, this.shot);
    } else {
      this.state = 'title';
      this.hud.showTitle(true);
      // warm up from the start line first: the title card cuts to it, and that cut must not be
      // the first time its view is drawn
      this.view.director.startOpening(course, new Vector3(this.s.x, this.s.y, this.s.z));
    }
    this.last = performance.now();
    await this.warmUp(dev);
    if (!this.shot && !linked && !invite) {
      this.hud.setLoading('Preparing the starting line…');
      this.stageTitle();
      await this.warmUp(dev);
    }
    this.input.onAction = (a, source) => this.onAction(a, source);
    this.hud.onStart = (m) => this.start(m);
    this.hud.onResult = (a) => this.onAction(a === 'again' ? 'confirm' : 'pause');
    this.hud.setLoading(null);
    telemetry.ready = true;
    if (linked) {
      this.state = 'run';
      telemetry.state = this.state;
      this.hud.showKeys();
    }
    this.last = performance.now();
    this.view.renderer.setAnimationLoop(() => this.frame());
    if (invite) { telemetry.state = 'race'; await this.race.enter(invite); }
  }

  /**
   * Warm-up behind the loading line. The first frames make the GPU process build every pipeline
   * and upload the baked 2K maps; JavaScript frame times look smooth while that backlog queues up
   * and then the picture stalls for seconds. Render real frames (the actual passes and targets)
   * and wait for the GPU to finish each one before the title is allowed to appear.
   */
  private async warmUp(dev: GPUDevice | undefined) {
    // Compile EVERY distinct material's WebGPU render pipeline behind the loading screen —
    // including meshes that start hidden or empty at z=0 (wheel speed discs, speed-lines, wind-rings,
    // distant Fortress LOD buckets, WallMoss pools, particle-puffs) and TrailMap's quad pass —
    // so zero pipelines are lazily compiled mid-ride.
    const seenMat = new Set<unknown>();
    const saved: Array<{
      obj: { visible: boolean; frustumCulled: boolean; count?: number };
      visible: boolean;
      frustumCulled: boolean;
      count?: number;
    }> = [];
    this.view.scene.traverse((o) => {
      const m = o as unknown as { isMesh?: boolean; isInstancedMesh?: boolean; material?: unknown; visible: boolean; frustumCulled: boolean; count?: number };
      if (!m.isMesh || !m.material) return;
      const mat = Array.isArray(m.material) ? m.material[0] : m.material;
      if (!mat || seenMat.has(mat)) return;
      seenMat.add(mat);
      saved.push({ obj: m, visible: m.visible, frustumCulled: m.frustumCulled, count: m.isInstancedMesh ? m.count : undefined });
      m.visible = true;
      m.frustumCulled = false;
      if (m.isInstancedMesh && (m.count ?? 0) === 0) m.count = 1;
    });
    this.view.particles.emit('grass', this.s.x, this.s.y, this.s.z, 1, 0);
    this.view.trail?.warmUp(this.view.renderer);
    for (let i = 0; i < 4; i++) {
      // Force SpeedBlur_P1 (+ Bloom), wheel speed discs, and WindFx lines/rings to draw on frame 0
      // while the rider is stationary so zero WebGPU pipelines lazily compile mid-ride.
      if (this.view.pipeline) this.view.pipeline.warmUpBlur = i === 0;
      if (this.view.rider) this.view.rider.warmUpDiscs = i === 0;
      if (this.view.windfx) this.view.windfx.warmUpFx = i === 0;
      try {
        this.frame();
      } finally {
        if (this.view.pipeline) this.view.pipeline.warmUpBlur = false;
        if (this.view.rider) this.view.rider.warmUpDiscs = false;
        if (this.view.windfx) this.view.windfx.warmUpFx = false;
      }
      if (i === 0) {
        // Restore hidden/empty meshes after frame 0 compiled their pipelines
        for (const s of saved) {
          s.obj.visible = s.visible;
          s.obj.frustumCulled = s.frustumCulled;
          if (s.count !== undefined) s.obj.count = s.count;
        }
      }
      if (dev?.queue?.onSubmittedWorkDone) await dev.queue.onSubmittedWorkDone();
      else await new Promise((r) => setTimeout(r, 60));
    }
    this.view.particles.clear();
    resetFrameWindow();
  }

  /** Expose for verification scripts. */
  get debug() { return { s: this.s, input: this.input, view: this.view, course: this.course, game: this }; }

  setFrozen(f: boolean) { this.frozen = f; }

  private onAction(a: string, source?: InputSource) {
    this.audio.start();
    if (this.state === 'stations') {
      this.parkMenu.action(a, source === 'gamepad');
      return;
    }
    if (this.state === 'title') {
      if (this.hud.guideOpen) {
        if (a === 'pause' || a === 'confirm' || a === 'light') this.hud.toggleGuide();
        return;
      }
      if (a === 'up' || a === 'down') { this.hud.moveSelection(a === 'up' ? -1 : 1); this.audio.ui('hover'); }
      if (a === 'confirm' || a === 'light') { this.audio.ui('confirm'); this.start(this.hud.selectedMode); }
      return;
    }
    if (this.state === 'results') {
      if (a === 'confirm' || a === 'restart' || a === 'light') { this.hud.showResults(null); if (this.mode !== 'race') this.beginRun(this.mode); }
      if (a === 'pause') { this.hud.showResults(null); this.toTitle(); }
      return;
    }
    if (this.state === 'run' && this.mode === 'race') {
      const riding = this.race.racing;
      if (!riding && (a === 'confirm' || a === 'light')) this.race.ready();
      if (a === 'pause') { if (riding) this.race.hud.menu = !this.race.hud.menu; else this.toTitle(); }
      // No restarts in a race. R picks the bike up and puts it back on the course.
      if (a === 'restart' && riding && !this.s.finished && this.s.mode !== 'bail' && (this.race.time ?? 0) > 0.5) rescue(this.s, this.ctx, 'reset');
      if (a === 'camera') this.classic = !this.classic;
      if (a === 'hud') this.hud.toggle();
      return;
    }
    if (this.state === 'run') {
      this.view.director.releaseOpening();
      if (a === 'restart') this.restart();
      if (a === 'camera' && this.mode === 'park') this.parkMenu.toggleView();
      else if (a === 'camera') { this.classic = !this.classic; this.saveData.settings.classicCam = this.classic; writeSave(this.saveData); }
      if (a === 'hud') this.hud.toggle();
      if (this.mode === 'park' && (a === 'pause' || a === 'backToGate')) {
        if (!this.hud.visible) this.hud.toggle();
        this.parkMenu.open(this.practice.destination);
      }
      else if (a === 'pause') this.toTitle();
      else if (a === 'backToGate') this.backToGate();
    }
  }

  private start(m: ModeId) {
    if (m === 'race') void this.enterRace(null);
    else this.beginRun(m);
  }

  /** Build the race course behind the loading screen, then take a place in a room. */
  private async enterRace(code: string | null) {
    this.audio.start();
    this.hud.setLoading('Laying out the course…');
    this.state = 'boot';
    this.view.renderer.setAnimationLoop(null);
    await new Promise(r => setTimeout(r, 60));
    this.hud.touch.immerse();
    this.course = this.race.course();
    this.view.setRace(this.course);
    this.rebakeCitadel();
    this.mode = 'race';
    this.newRun('race', false);
    this.state = 'run';
    telemetry.state = 'race';
    this.hud.showTitle(false);
    this.hud.setClockVisible(true);
    this.view.director.opening = 1;
    this.view.director.reset(this.camInput(0));
    this.firstRun = false;
    this.last = performance.now();
    await this.warmUp(this.dev);
    this.hud.setLoading(null);
    this.last = performance.now();
    this.view.renderer.setAnimationLoop(() => this.frame());
    await this.race.enter(code);
  }

  private toTitle() {
    this.parkMenu.hide();
    if (this.mode === 'race') this.race.leave();
    if (this.mode === 'park') {
      this.practice.address(true);
      // A direct sandbox link only downloaded the bike. Load the mountain on demand.
      if (!this.descent) { location.replace(location.href); return; }
      this.course = this.descent;
      this.view.leavePractice(this.descent);
    }
    this.state = 'title';
    telemetry.state = 'title';
    this.hud.showTitle(true);
    // the title card is always staged on the Descent
    if (this.course !== this.descent) {
      this.descent ??= buildDescent();
      this.course = this.descent;
      this.view.setCourse(this.course);
      this.rebakeCitadel();
    }
    this.mode = 'timeAttack';
    this.newRun(this.mode, true);
    this.stageTitle();
  }

  /**
   * The title card: the rider waits on the meadow at TITLE_VISTA with the whole Citadel ahead.
   * Nothing is simulated in the title state; beginRun cuts to the start line.
   */
  private stageTitle() {
    const c = this.course, s = this.s;
    s.x = TITLE_VISTA.x; s.z = TITLE_VISTA.z; s.heading = TITLE_VISTA.heading;
    s.y = c.heightAt(s.x, s.z, 1e9);
    const n = c.hf.sample(s.x, s.z, { h: 0, nx: 0, ny: 1, nz: 0 });
    s.nx = n.nx; s.ny = n.ny; s.nz = n.nz;
    snapshot(s, this.prevSnap);
    snapshot(s, this.curSnap);
    this.capeReset = true;
    this.view.director.startOpening(c, new Vector3(s.x, s.y, s.z), 'title');
  }

  beginRun(m: Exclude<ModeId, 'race'>) {
    if (m === 'park') {
      const course = this.practice.course();
      if (this.mode !== 'park' || this.course !== course) this.view.setPractice(course, this.practice.spots);
      this.course = course;
    }
    this.audio.start();
    // the run-start whoosh (title or results -> the start line); R's restart plays its own
    this.audio.ui('transition');
    // a rider on the touch controls gets the whole screen, sideways, where the browser allows
    this.hud.touch.immerse();
    // from the title card the run is a cut, not a move: the rider was waiting 2.4 km down the hill
    if (this.state === 'title') this.hud.flashWipe();
    if (m === 'endless' && this.course.kind !== 'endless') {
      const gen = new EndlessGenerator(Date.now() % 100000);
      this.course = gen.course;
      this.view.setCourse(this.course);
      this.rebakeCitadel();
    } else if (m !== 'endless' && m !== 'park' && this.course !== this.descent) {
      this.course = this.descent;
      this.view.setCourse(this.course);
      this.rebakeCitadel();
    }
    this.mode = m;
    this.newRun(m, this.firstRun);
    this.state = 'run';
    telemetry.state = 'run';
    this.hud.showTitle(false);
    this.hud.setClockVisible(true);
    this.hud.showKeys();
    if (this.firstRun && this.mode !== 'endless' && m !== 'park') {
      this.view.director.startOpening(this.course, new Vector3(this.s.x, this.s.y, this.s.z));
    } else {
      this.view.director.opening = 1;
      this.view.director.reset(this.camInput(0));
    }
    this.firstRun = false;
  }

  newRun(m: GameMode, _opening: boolean) {
    const c = this.course;
    const y = c.heightAt(c.start.x, c.start.z, 1e9);
    this.s = createRiderState(c.start.x, y, c.start.z, c.start.heading);
    const sn = c.hf.sample(c.start.x, c.start.z, { h: 0, nx: 0, ny: 1, nz: 0 });
    this.s.nx = sn.nx; this.s.ny = sn.ny; this.s.nz = sn.nz;
    this.s.glideCharge = 1.6;
    this.waiting = m === 'park';
    if (m === 'park') {
      this.input.clearEdges();
      this.s.zone = c.zoneAt(c.start.z);
      this.practice.restart();
      resetItems(c);
      this.view.updatePractice(0, this.s.z);
      snapshot(this.s, this.drawSnap);
      this.parkMenu.start();
    }
    if (m === 'race') { this.input.clearEdges(); this.s.zone = c.zoneAt(c.start.z); resetItems(c); }
    this.ctx = createSimContext(c, this.ev, m === 'race' ? 'park' : m);
    if (m === 'race') { this.ctx.trickGain = RACE.trickGain; this.ctx.slam = RACE.slam; }
    this.ctx.pure = this.saveData.settings.pure;
    snapshot(this.s, this.prevSnap);
    snapshot(this.s, this.curSnap);
    this.acc = 0;
    this.ghostRec = new GhostTrack();
    this.ghostPB = m === 'endless' || m === 'park' || m === 'race' ? null : GhostTrack.parse(this.saveData.ghost);
    this.view?.ghost.setTrack(this.ghostPB);
    this.view?.particles.clear();
    this.view?.windfx.reset();
    if (this.view) {
      const b = this.view.birds;
      b.reset();
      b.setGround((x, z) => c.heightAt(x, z, 1e9));
      b.setPerches(() => this.perches(c));
    }
    this.capeReset = true;
    this.usedHeavy = false;
    this.usedPedal = false;
    this.promptT = 0;
    this.hud.resetRide();
    this.startState = this.s;
  }

  /** R: restart within 150 ms (no fade, six-frame white wipe, cached start). */
  restart() {
    const t0 = performance.now();
    // If Endless has scrolled past its ring buffer origin, rebuild the generator so start rows exist
    if (this.mode === 'endless' && this.course.hf.rowLo > 0) {
      const gen = new EndlessGenerator(this.course.seed);
      this.course = gen.course;
      this.view.setCourse(this.course);
      this.rebakeCitadel();
    }
    this.newRun(this.mode, false);
    this.view.director.opening = 1;
    this.view.director.reset(this.camInput(0));
    this.hud.flashWipe();
    this.ev.emit({ type: 'restart' });
    (telemetry as unknown as { restartMs: number }).restartMs = +(performance.now() - t0).toFixed(2);
  }

  private backToGate() {
    const s = this.s;
    const gates = this.course.gates.filter((g) => g.z > s.z).sort((a, b) => a.z - b.z);
    const g = gates[0];
    if (!g) return;
    s.x = g.x; s.z = g.z - 2; s.y = this.course.heightAt(s.x, s.z, 1e9);
    s.mode = 'ground'; s.heading = 0; s.speed = 10; s.immune = 1;
    this.capeReset = true;
  }

  private onEvent(e: GameEvent) {
    this.audio.onEvent(e);
    if (this.mode === 'park') {
      if (e.type === 'respawn') {
        this.capeReset = true;
        resetItems(this.course, this.s.z);
      }
      this.parkMenu.event(e, this.s);
      return;
    }
    this.hud.onEvent(e);
    const v = this.view;
    if (!v) return;
    const s = this.s;
    switch (e.type) {
      case 'land':
        if (e.grade !== 'butter') v.particles.emit('grass', s.x, s.y, s.z, Math.round(6 + e.impact * 2), 0.6, s.vx * 0.2, 0, s.vz * 0.2);
        v.trail.stampLanding(s.x, s.z, Math.min(1, 0.3 + e.impact / 12));
        break;
      // (no petal burst on a hop: thrown straight up from a bike doing 20 m/s, they hung in the air
      // behind it and read as white specks jumping about the frame)
      case 'pop': if (e.crest === 'perfect') v.director.fovKick = 2; break;
      case 'gate': v.director.fovKick = 3; break;
      case 'driftBoost': {
        // the rear wheel bites: a crisp burst off the tyre, thrown back along the line
        v.director.fovKick = e.tier === 'super' ? 3.5 : 2.2;
        const [rx, rz] = this.rearContact(s.x, s.z, s.heading, s.driftAngle);
        const fx = -Math.sin(s.heading), fz = -Math.cos(s.heading);
        const n = e.tier === 'super' ? 36 : 22;
        if (e.stone) {
          v.particles.spray('spark', rx, s.y + 0.05, rz, n, -fx * 6, 2.5, -fz * 6, 3);
          v.particles.spray('dust', rx, s.y + 0.05, rz, Math.round(n / 2), -fx * 3, 1, -fz * 3, 1.5, 0.3);
        } else {
          v.particles.spray('blade', rx, s.y + 0.05, rz, n, -fx * 5, 3.5, -fz * 5, 2.5);
          v.particles.spray('loam', rx, s.y + 0.05, rz, Math.round(n / 2), -fx * 4, 3, -fz * 4, 2);
        }
        break;
      }
      case 'driftHop': v.particles.spray(s.stone ? 'dust' : 'blade', s.x, s.y + 0.05, s.z, 10, 0, 2, 0, 2, 0.3); break;
      case 'latch': {
        // the tyres bite the coping: dust, as much as the drop onto it; landed with the rear already
        // out over the edge, it scrapes in with a first burst of sparks
        v.particles.emit('dust', s.x, s.y, s.z, Math.round(4 + Math.min(8, e.impact * 2)), 0.3);
        if (s.railScrape > 0.2) v.particles.spray('spark', s.x, s.y + 0.03, s.z, Math.round(6 + 8 * s.railScrape), s.vx * 0.4, 1.8, s.vz * 0.4, 2.2, 0.2);
        v.director.jolt(Math.min(0.9, 0.15 + e.impact * 0.12));
        break;
      }
      case 'railSnap':
        // the slide squares up and the rear bites: the lens punches (the spark burst is the rig's own)
        v.director.fovKick = Math.max(v.director.fovKick, 1.6 + 1.4 * e.charge);
        break;
      case 'unlatch':
        // an End Pop kicks off the last stone
        if (e.endPop) {
          v.director.fovKick = 2.4;
          v.particles.spray('ember', s.x, s.y - 0.05, s.z, 22, s.vx * 0.3, 1.2, s.vz * 0.3, 2.8, 0.2);
          v.particles.spray('dust', s.x, s.y - 0.05, s.z, 6, s.vx * 0.2, 0.6, s.vz * 0.2, 1, 0.2);
        }
        break;
      case 'railJoint':
        // a stone joint under the tyres: a knock through the frame, harder across the stone in a slide
        if (e.merlon || e.slide > 0.2) v.particles.emit('chip', s.x, s.y, s.z, 1 + Math.round(2 * e.slide), 0.1);
        v.director.jolt(0.12 + 0.4 * e.slide);
        break;
      case 'bonk':
        // the tyres knock the stone's top: grit and a few pale sparks off the coping, thrown on with the bike
        v.director.fovKick = Math.max(v.director.fovKick, 1.2);
        v.particles.emit('chip', e.x, e.y, e.z, 5, 0.25, s.vx * 0.15, 1.5, s.vz * 0.15);
        v.particles.spray('dust', e.x, e.y + 0.02, e.z, 8, s.vx * 0.2, 1.1, s.vz * 0.2, 1.2, 0.25);
        v.particles.spray('spark', e.x, e.y + 0.03, e.z, 6, s.vx * 0.3, 1.6, s.vz * 0.3, 2, 0.15);
        break;
      case 'pump': {
        // a pumped roller whispers at once (the rhythm's payout comes every third): the Shift timing is seen, not guessed
        if (!e.good) break;
        const p = new Vector3(s.x, s.y + 1.2, s.z).project(v.director.cam);
        this.hud.callout(e.streak > 1 ? `pump ×${e.streak}` : 'pump', Math.min(0.85, Math.max(0.15, p.x * 0.5 + 0.5 + 0.08)), 0.5 - p.y * 0.5, undefined, true);
        break;
      }
      case 'bell': v.birds.bell(); break;
      case 'zone': if (this.mode === 'race') this.race.hud.hint(e.name); break;
      case 'ring': {
        const r = this.course.rings.find((q) => q.index === e.index && q.chain === e.chain);
        if (r) v.windfx.markPassed(r);
        break;
      }
      case 'slam': v.director.fovKick = 3; v.director.jolt(0.5); v.particles.emit('dust', s.x, s.y, s.z, 14, 0.5); if (this.mode === 'race') this.race.hud.note(`Slam +${e.gain.toFixed(1)} m/s`); break;
      case 'bounce': v.director.fovKick = 1.5 + 0.5 * Math.min(5, e.n); this.audio.onEvent({ type: 'pop', crest: 'perfect', speed: s.speed }); break;
      case 'respawn': this.capeReset = true; if (this.mode === 'race') resetItems(this.course, s.z); break;
      case 'finish': this.onFinish(); break;
      case 'callout': {
        // landings, manuals, wall rides and the crown read on the trick indicator instead
        if (PILL_CALLOUTS.has(e.text)) break;
        const p = new Vector3(s.x, s.y + 1.2, s.z).project(v.director.cam);
        this.hud.callout(e.text.toLowerCase(), Math.min(0.85, Math.max(0.15, p.x * 0.5 + 0.5 + 0.08)), 0.5 - p.y * 0.5, e.value);
        break;
      }
    }
  }

  private onFinish() {
    const s = this.s;
    if (this.mode === 'race') { this.race.finish(s); return; }
    const sd = this.saveData;
    sd.runs++;
    let pb = false;
    if (this.mode === 'timeAttack' && (sd.bestTime === null || s.runTime < sd.bestTime)) {
      sd.bestTime = s.runTime; sd.bestSplits = [...s.splits]; sd.ghost = this.ghostRec.serialize(); pb = true;
    }
    if (this.mode === 'flowScore' && s.score > sd.bestScore) { sd.bestScore = s.score; pb = true; }
    writeSave(sd);
    const medal = medalFor(s.runTime);
    setTimeout(() => {
      this.state = 'results';
      telemetry.state = 'results';
      this.hud.showResults(`<h2>${this.mode === 'flowScore' ? 'FLOW SCORE' : 'GATEHOUSE'}</h2>
        <div class="row">time ${fmt(s.runTime)}${sd.bestTime ? ` · best ${fmt(sd.bestTime)}` : ''}</div>
        <div class="row">score ${s.score}${sd.bestScore ? ` · best ${sd.bestScore}` : ''}</div>
        ${this.mode === 'timeAttack' && medal ? `<div class="row medal">${medal.toLowerCase()} medal</div>` : ''}
        ${pb ? '<div class="row medal">personal best</div>' : ''}
`);
    }, 2600);
  }

  /** Only the mistakes are worth reading at speed. */
  private raceNote = (text: string, miss?: boolean) => { if (miss || /ounce|Needle/.test(text)) this.race.hud.note(text.split(' · ')[0]); };

  /** World XZ of the rear tyre's contact patch for a rider at (x, z) yawed by the slip angle. */
  private rearContact(x: number, z: number, heading: number, driftAngle: number): [number, number] {
    const yaw = heading - driftAngle, pf = DRIFT.pivotFwd, back = PHYS.wheelOffset;
    const ox = -pf * Math.sin(heading) + pf * Math.sin(yaw), oz = -pf * Math.cos(heading) + pf * Math.cos(yaw);
    return [x + ox + back * Math.sin(yaw), z + oz + back * Math.cos(yaw)];
  }

  /**
   * Rooster tail while sliding: the rear tyre throws turf (torn blades, dark loam) or stone grit and
   * sparks out of the outside of the turn and back, denser and faster with speed and slip angle.
   */
  private slideSpray(snap: RiderSnapshot, dt: number) {
    const s = this.s;
    const sp = snap.speed;
    if (s.mode === 'ground' && s.braking && sp > 5 && dt > 0) { this.brakeSpray(snap, dt); return; }
    const depth = Math.min(1, Math.abs(snap.driftAngle) / DRIFT.angleMax);
    if (s.mode !== 'ground' || !s.drifting || depth < 0.05 || dt <= 0) { this.sprayAcc = 0; return; }
    this.sprayAcc += dt * (30 + sp * 7) * (0.35 + depth);
    const n = Math.floor(this.sprayAcc);
    if (n <= 0) return;
    this.sprayAcc -= n;
    const [rx, rz] = this.rearContact(snap.x, snap.z, snap.heading, snap.driftAngle);
    // travel forward, and the outside of the turn (the side the rear kicks toward)
    const fx = -Math.sin(snap.heading), fz = -Math.cos(snap.heading);
    const dir = Math.sign(snap.driftAngle) || 1;
    const ox = -dir * -fz, oz = -dir * fx; // right of travel is (-fz, fx)
    const out = 2.5 + sp * 0.22 * depth, back = 1.5 + sp * 0.12, up = 2 + depth * 2.5;
    const vx = ox * out - fx * back, vz = oz * out - fz * back;
    const y = snap.y + 0.04;
    if (s.stone) {
      this.view.particles.spray('dust', rx, y, rz, Math.max(1, Math.round(n * 0.4)), vx * 0.5, up * 0.4, vz * 0.5, 1.2, 0.2);
      if (Math.random() < 0.6) this.view.particles.spray('spark', rx, y, rz, Math.max(1, Math.round(n * 0.5)), vx * 1.3, up * 0.8, vz * 1.3, 2.2, 0.08);
      if (Math.random() < 0.3) this.view.particles.spray('chip', rx, y, rz, 1, vx, up, vz, 1.5);
    } else {
      this.view.particles.spray('blade', rx, y, rz, Math.max(1, Math.round(n * 0.6)), vx, up, vz, 1.6);
      this.view.particles.spray('loam', rx, y, rz, Math.max(1, Math.round(n * 0.4)), vx * 0.8, up * 0.9, vz * 0.8, 1.2);
      if (Math.random() < 0.08) this.view.particles.spray('petal', rx, y, rz, 1, vx * 0.6, up, vz * 0.6, 1);
    }
  }

  /** Straight braking at speed: the rear tyre drags and kicks a low fan of loam / grit straight back. */
  private brakeSpray(snap: RiderSnapshot, dt: number) {
    const sp = snap.speed;
    this.sprayAcc += dt * (sp * 2.2);
    const n = Math.floor(this.sprayAcc);
    if (n <= 0) return;
    this.sprayAcc -= n;
    const [rx, rz] = this.rearContact(snap.x, snap.z, snap.heading, 0);
    const fx = -Math.sin(snap.heading), fz = -Math.cos(snap.heading);
    const vx = fx * sp * 0.25, vz = fz * sp * 0.25, y = snap.y + 0.04;
    if (this.s.stone) this.view.particles.spray('dust', rx, y, rz, n, vx * 0.5, 0.6, vz * 0.5, 0.8, 0.2);
    else this.view.particles.spray('loam', rx, y, rz, n, vx, 1.2, vz, 0.9);
  }

  private camInput(dt: number) {
    const s = this.s;
    return {
      s: this.drawSnap.x === 0 && this.drawSnap.z === 0 ? this.curSnap : this.drawSnap,
      mode: s.mode, airT: s.airT, pred: s.predLand, apexIn: s.apexIn, gliding: s.gliding, finished: s.finished && this.mode !== 'race',
      shake: s.shake, tier: s.tier, course: this.course, citadel: this.view.citadel?.group.position ?? this.noCitadel,
      classic: this.classic, sandbox: this.mode === 'park', side: this.mode === 'park' && this.practice.side, dt, time: this.time,
    };
  }

  private frame() {
    const now = performance.now();
    const rawDtMs = now - this.last;
    let dt = rawDtMs / 1000;
    this.last = now;
    recordFrame(rawDtMs);
    dt = Math.min(dt, 0.1);
    if (this.mode === 'park' && this.practice.slow) dt *= 0.5;
    if (this.frozen) dt = 0;
    this.time += dt;
    this.input.pollPad(this.state === 'stations');
    // the mouse buttons are trick buttons only during a run: on the title and results cards a click is a click
    const riding = this.state === 'run' && !(this.mode === 'race' && this.race.hud.cardOpen);
    this.input.gameplayMouse = riding;
    this.hud.touch.setLive(riding && !this.shot);
    const raceT = this.mode === 'race' ? this.race.time : null;

    if (this.state === 'run' && !this.frozen) {
      const tStart = performance.now();
      this.acc += dt;
      // Everyone leaves together: hold the bike on the line until the shared clock reaches zero.
      if (this.mode === 'race' && (raceT === null ? !this.s.finished : raceT < 0)) this.acc = 0;
      let ticks = 0;
      while (this.acc >= DT && ticks < 24) {
        this.input.frame(this.inp);
        if (this.waiting) {
          const backingUp = this.inp.down > 0.3 && this.inp.up <= 0.08;
          if (this.inp.up <= 0.08 && !backingUp) { this.acc = 0; break; }
          this.waiting = false;
          this.s.speed = backingUp ? 0 : this.practice.launchSpeed;
          this.s.vz = -this.s.speed;
        }
        if (this.inp.heavy > 0.5) this.usedHeavy = true;
        if (this.inp.up > 0.1) this.usedPedal = true;
        // Release any held opening shot on analog gamepad throttle/steer or pre-held keys too
        if (this.view.director.opening < 0 && (this.inp.up > 0.05 || this.inp.down > 0.05 || Math.abs(this.inp.steer) > 0.05 || this.s.speed > 0.5)) {
          this.view.director.releaseOpening();
        }
        if (this.state === 'run' && !this.s.finished) {
          snapshot(this.s, this.prevSnap);
          this.prevVy = this.s.vy;
          step(this.s, this.inp, this.ctx, DT);
          if (this.mode === 'park') {
            stepItems(this.course, this.s, DT, this.parkMenu.feedback, this.ev);
            this.parkMenu.tick(this.s, DT);
          }
          if (this.mode === 'race') {
            stepItems(this.course, this.s, DT, this.raceNote, this.ev);
            this.race.reportFalls();
            const was = this.offT;
            this.offT = keepOnTrack(this.s, this.ctx, was, DT);
            if (was && !this.offT && this.s.mode === 'bail') this.race.hud.note('Back to the track');
          }
          this.vAccel = this.vAccel * 0.8 + ((this.s.vy - this.prevVy) / DT) * 0.2;
          snapshot(this.s, this.curSnap);
          if (this.mode === 'park') this.practice.record(this.s, DT);
          else if (this.mode !== 'endless' && this.mode !== 'race') this.ghostRec.record(this.s.runTime, this.s.x, this.s.y, this.s.z, this.s.heading, DT);
        } else if (this.s.finished) {
          // coast through the Gatehouse
          snapshot(this.s, this.prevSnap);
          this.inp.steer = 0; this.inp.heavy = 0; this.inp.lightPressed = false;
          // Pull up past the line and watch the others come in.
          if (this.mode === 'race') { this.inp.up = 0; this.inp.down = 1; }
          step(this.s, this.inp, this.ctx, DT);
          snapshot(this.s, this.curSnap);
        }
        this.acc -= DT;
        ticks++;
        telemetry.ticks++;
        // Stop on the crossing tick even when the renderer is catching up several ticks at once.
        if (this.mode === 'park' && this.practice.isYard && (this.s.z < yardEnd || this.s.z > 60)) {
          this.restart();
          this.parkMenu.feedback('End of the grid · back at your start');
          break;
        }
        if (this.mode === 'park' && !this.practice.isYard && this.course.start.z - this.s.z >= runLength) {
          bankLine(this.s, this.ev);
          this.acc = 0;
          this.parkMenu.open('lines', this.s);
          break;
        }
      }
      // A slow frame loses simulation time. The race clock does not wait, so neither does the bike's.
      if (raceT !== null && raceT > 0 && !this.s.finished && Math.abs(raceT - this.s.runTime) > 0.2) this.s.runTime = raceT;
      telemetry.simTickMs = ticks ? +((performance.now() - tStart) / ticks).toFixed(3) : telemetry.simTickMs;
      if (this.mode === 'park') {
        this.view.updatePractice(this.s.runTime, this.s.z);
      }
      this.course.stream?.(this.s.z);
      // endless: the Citadel hangs on the horizon at 0.985x, gently following the curved valley axis
      if (this.course.kind === 'endless') {
        const off = this.s.z * 0.985;
        const xShift = (this.course.wallX(this.s.z) - 30) * 0.45;
        this.view.citadel.group.position.set(CITADEL_PLACEMENT.pos[0] + xShift, CITADEL_PLACEMENT.pos[1] + (endlessBaseY(off) - 300), CITADEL_PLACEMENT.pos[2] + off);
        this.view.citadel.group.updateMatrixWorld(true);
        this.slideCitadelShadow();
        // the range slides with the horizon too (snapped, so its two instance matrices rarely change)
        const mz = Math.round(off / 8) * 8;
        if (mz !== this.mountainZ) { this.mountainZ = mz; this.view.mountains.place(mz, endlessBaseY(mz) - 300); }
        if (this.s.stillness > 3 && this.s.speed < 0.5 && this.state === 'run') { this.s.finished = true; this.onEndlessEnd(); }
      }
      // control prompts: pedal first (nothing moves the bike for you), then Heavy if unused
      this.promptT += dt;
      const pedalHint = this.mode !== 'park' && this.mode !== 'race' && !this.usedPedal && this.s.speed < 3 && this.promptT > 1.2;
      const heavyHint = this.mode !== 'park' && this.mode !== 'race' && this.usedPedal && !this.usedHeavy && this.promptT > 6 && this.promptT < 16 && this.mode !== 'endless';
      this.hud.setPrompt(pedalHint ? 'hold w to pedal' : heavyHint ? 'hold shift' : null);
    }

    const alpha = this.frozen ? 1 : Math.min(1, this.acc / DT);
    lerpSnapshot(this.prevSnap, this.curSnap, alpha, this.drawSnap);
    const s = this.s;
    const snap = this.drawSnap;
    if (this.isNaN(snap)) telemetry.nanCount++;

    if (this.state !== 'boot') {
      this.view.riderPose(snap, {
        bail: s.mode === 'bail' ? s.bailT : 0,
        glide: s.gliding ? 1 : 0,
        banner: s.trick.arms,
        time: this.time,
        verticalAccel: s.mode === 'ground' ? this.vAccel : 0,
      }, dt);
      const g = this.course.heightAt(snap.x, snap.z, snap.y + 1);
      this.view.stepCape(snap, {
        glide: s.gliding ? 1 : 0, grind: s.mode === 'grind' ? 1 : 0,
        updraft: this.course.updraftAt(s.x, s.y, s.z) ? 1 : 0,
        still: s.stillness > 0 ? 1 : 0,
        chargeLeft: s.glideCharge / Math.max(0.1, PHYS.G ? 1.6 + 0.2 * s.tier : 1),
        groundY: g, shadowed: s.shadowed ? 1 : 0, tier: s.tier, frozen: this.frozen, air: this.shotAir ?? undefined,
      }, this.frozen ? 1 / 120 : dt, this.time, this.capeReset);
      this.capeReset = false;
      if (!this.shot) this.view.director.update(this.camInput(dt));
      if (this.mode === 'race' && this.state === 'run') this.ctx.slip += (this.race.frame(dt, this.time, s, snap, this.view) - this.ctx.slip) * Math.min(1, dt * 5);
      const pad = this.input.readPad();
      if (this.mode === 'park') {
        this.parkMenu.update(s, this.course, this.view.director.cam, this.waiting, this.hud.touch.on, this.input.padInUse);
      } else if (!this.frozen) this.slideSpray(snap, dt);
      // drift callouts are placed by the HUD itself: keep its anchor on the rider
      const ap = this.anchorV.set(snap.x, snap.y + 1.2, snap.z).project(this.view.director.cam);
      this.hud.anchor.x = Math.min(0.85, Math.max(0.15, ap.x * 0.5 + 0.5 + 0.08));
      this.hud.anchor.y = 0.5 - ap.y * 0.5;
      const grounded = s.mode === 'ground';
      const drsActive = (this.state === 'run' || this.state === 'title') && !this.frozen && !this.shot && !document.hidden;
      this.view.updateResolution(rawDtMs, now, drsActive);
      this.view.render({
        snap, time: this.time, flightTime: this.state === 'title' ? this.time : s.runTime, dt, tier: s.tier, glide: s.gliding ? 1 : 0, grounded,
        flowGain: 0.7 + s.tier * 0.15, landed: this.landedPop, blurSpeed: s.speed, frozen: this.frozen,
      });
      telemetry.drawCalls = this.view.drawCalls;
      telemetry.drawCallsPeak = Math.max(telemetry.drawCallsPeak, telemetry.drawCalls);
      telemetry.wideRenders = this.view.wideRenders;
      telemetry.triangles = this.view.triangles;
      telemetry.cpuRenderMs = +this.view.frameMs.toFixed(2);
      if (this.view.scaler && (!telemetry.resolution || (telemetry.frames & 7) === 0 || this.view.scaler.width !== telemetry.resolution.width || this.view.scaler.height !== telemetry.resolution.height)) {
        telemetry.resolution = this.view.scaler.snapshot();
      }
      this.hud.update(dt, {
        time: s.runTime, flow: s.flow, lineOpen: s.line.open, lineTotal: s.line.total, mult: s.line.mult, score: s.score,
        endless: this.mode === 'endless', distance: s.distance,
      }, this.state === 'run' ? this.rideFrame() : undefined);
      this.hud.inputViz.update(pad, this.mode !== 'park' || this.input.padInUse);
      this.audio.update({
        speed: this.state === 'stations' ? 0 : s.speed, grounded, slide: s.slide, pedaling: s.pedaling, mode: s.mode, flow: s.flow, tier: s.tier,
        capeFlutter: this.state === 'stations' ? 0 : s.speed, shadowed: s.shadowed, boost: s.boostT, gliding: s.gliding, still: s.stillness > 0,
        // the slide's skid layer, and a lighter rear-brake skid while braking hard at speed
        drift: s.drifting ? Math.min(1, Math.abs(s.driftAngle) / DRIFT.angleMax) : s.braking && grounded && s.speed > 4 ? 0.3 * Math.min(1, s.speed / 16) : 0,
        stone: s.stone,
        railYaw: s.mode === 'grind' ? Math.abs(s.railYaw) : 0,
      }, dt);
      const r = telemetry.rider;
      r.x = +s.x.toFixed(2); r.y = +s.y.toFixed(2); r.z = +s.z.toFixed(2); r.speed = +s.speed.toFixed(2);
      r.mode = s.mode; r.flow = +s.flow.toFixed(1); r.tier = s.tier; r.score = s.score + (s.line.open ? s.line.total : 0); r.airT = +s.airT.toFixed(2); r.distance = +s.distance.toFixed(2);
      telemetry.events = this.ev.recent;
    }
  }

  /**
   * The trick indicator's view of the rider, read (never written) from the sim: in the air, the
   * tricks in hand that are finished, the one being thrown, then the spin and flip being flown
   * (whole turns committed so far). Rotations are only banked on touchdown, so they are named here
   * from the turn they are committed to.
   */
  private rideFrame(): RideFrame {
    const s = this.s, k = s.trick, r = this.ride, chain = r.chain;
    r.mode = s.mode; r.airT = s.airT; r.speed = s.speed; r.manual = s.manual;
    r.lineOpen = s.line.open; r.mult = s.line.mult;
    r.drift = s.drifting && s.mode === 'ground' ? Math.min(1, s.driftCharge / DRIFT.chargeCap) : -1;
    r.driftStage = s.driftT >= DRIFT.superT ? 2 : s.driftT >= DRIFT.commitT && s.driftCharge >= DRIFT.commitCharge ? 1 : 0;
    // the rail: rolling (0), or a stone slide's charge (0..1) and whether letting go now snaps (1)
    const sliding = s.mode === 'grind' && (s.railSlideT > 0 || Math.abs(s.railYaw) > GRIND.slideFrom);
    r.rail = s.mode !== 'grind' ? -1 : sliding ? Math.max(0.02, s.railSlideCharge) : 0;
    r.railStage = sliding && s.railSlideT >= GRIND.snapCommit ? 1 : 0;
    chain.length = 0;
    r.live = -1;
    if (s.mode === 'air') {
      for (const p of k.pending) chain.push(p.name.toUpperCase());
      if (k.name) { r.live = chain.length; chain.push(k.name.toUpperCase()); }
      const TAU = Math.PI * 2;
      // (driven: named by the half-turns turned so far, live while it is still coming round)
      const half = Math.round(Math.abs(k.yaw) / Math.PI);
      if (half) {
        if (k.yawV !== 0) r.live = chain.length;
        chain.push(spinName(half));
      }
      const flips = Math.round(k.pitch / TAU);
      if (flips) {
        if (k.pitchV !== 0) r.live = chain.length;
        chain.push((Math.abs(flips) >= 2 ? 'DOUBLE ' : '') + (flips > 0 ? 'BACKFLIP' : 'FRONTFLIP'));
      }
    }
    return r;
  }

  /** Draw the Citadel's sun map where the Citadel stands now, and remember it (see `citBake`). */
  private rebakeCitadel() {
    const v = this.view, c = v.cit;
    v.bakeCitadel();
    this.citBake = {
      pos: v.citadel.group.position.clone(), matrix: c.matrix.value.clone(),
      camPos: c.camPos.value.clone(), center: c.center.value.clone(),
    };
  }

  /**
   * Endless: carry the Citadel's sun map along with the Citadel. Only the Citadel is drawn into it,
   * so translating the light camera by the Citadel's offset is mathematically exact; rebake only
   * if not yet baked or after extreme float-precision drift (> 15 km).
   */
  private slideCitadelShadow() {
    const v = this.view, p = v.citadel.group.position;
    if (!this.citBake || Math.abs(p.z - this.citBake.pos.z) > 15000) { this.rebakeCitadel(); return; }
    const b = this.citBake, c = v.cit;
    const dx = p.x - b.pos.x, dy = p.y - b.pos.y, dz = p.z - b.pos.z;
    c.matrix.value.multiplyMatrices(b.matrix, this.citShift.makeTranslation(-dx, -dy, -dz));
    c.camPos.value.set(b.camPos.x + dx, b.camPos.y + dy, b.camPos.z + dz);
    c.center.value.set(b.center.x + dx, b.center.y + dy, b.center.z + dz);
  }

  /** Bird perches on this course: the top of every gate arch and big turret (rebuilt when the kit list changes). */
  private perches(c: Course): readonly Perch[] {
    const pc = this.perchCache, src = c.placements;
    if (pc.src === src && pc.n === src.length) return pc.out;
    const out: Perch[] = [];
    for (const p of src) {
      const top = p.asset === 'gate' || p.asset === 'turretL' || p.asset === 'turretLB' ? this.perchTop[p.asset] : undefined;
      if (top === undefined) continue;
      out.push({ x: p.x, y: p.y + top * p.sy, z: p.z, kind: p.asset === 'gate' ? 'gate' : 'turret' });
    }
    this.perchCache = { src, n: src.length, out };
    return out;
  }

  private onEndlessEnd() {
    const s = this.s;
    const sd = this.saveData;
    const dist = Math.round(s.distance);
    if (dist > sd.bestEndless) sd.bestEndless = dist;
    writeSave(sd);
    this.state = 'results';
    this.hud.showResults(`<h2>THE WIND DIED</h2><div class="row">${dist} m · score ${s.score}</div><div class="row">best ${sd.bestEndless} m</div>`);
  }

  private isNaN(s: RiderSnapshot) {
    return !(s.x === s.x && s.y === s.y && s.z === s.z && s.speed === s.speed && s.heading === s.heading);
  }
}
