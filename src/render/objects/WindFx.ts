// Wind rings (thin #EAF0FF loops, faint by design) and the air streaming past at real speed.
import {
  InstancedMesh, TorusGeometry, PlaneGeometry, MeshBasicNodeMaterial, Object3D, Vector3, DoubleSide, AdditiveBlending, InstancedBufferAttribute, DynamicDrawUsage,
} from 'three/webgpu';
import { uniform, frameGroup, float, uv, smoothstep, abs, dot, normalize, normalWorld, cameraPosition, positionWorld, length, attribute, max, mrt, vec4 } from 'three/tsl';
import { FX } from '../../config/look';
import { QUALITY } from '../../config/quality';
import { col } from '../tsl/palette';
import type { Ring } from '../../world/types';

/** Streak budget, and the speed (m/s) below which the air is never drawn. */
const LINES = 24;
const SPEED_LO = 24;

export class WindFx {
  readonly rings: InstancedMesh;
  readonly lines: InstancedMesh;
  readonly lineAlpha = uniform(0).setGroup(frameGroup);
  private dummy = new Object3D();
  private passed = new Set<Ring>();
  private seeds: Vector3[] = [];
  /** Per streak: how far through its pass it is (0..1, faded at both ends) times whether it is in play. */
  private life: InstancedBufferAttribute;
  /** Streaks in play, eased so they join and leave one at a time rather than switching as a set. */
  private active = 0;
  private dir = new Vector3(0, 0, -1);
  private off = new Vector3();
  private static readonly UP = new Vector3(0, 1, 0);

  constructor() {
    const rm = new MeshBasicNodeMaterial();
    rm.colorNode = col(FX.windLine);
    // brightest where the loop turns edge-on to the eye, almost nothing face-on: a glint of moving air
    const toCam = cameraPosition.sub(positionWorld);
    const camDist = length(toCam);
    const rimV = float(1).sub(abs(dot(normalize(normalWorld), toCam.div(max(camDist, 1e-4)))));
    // and it dissolves as it nears the lens: a ring is a circle hanging ahead on the line, not a
    // loop sweeping through the foreground
    const nearFade = smoothstep(FX.ringFade[0], FX.ringFade[1], camDist);
    // and with distance: a ring is a cue for the next few seconds of the line, not a mark on the far meadow
    const farFade = float(1).sub(smoothstep(FX.ringFar[0], FX.ringFar[1], camDist));
    rm.opacityNode = float(FX.ringOpacity).mul(rimV.mul(0.75).add(0.25)).mul(nearFade).mul(farFade);
    rm.transparent = true;
    rm.depthWrite = false;
    if (QUALITY.useMrt) {
      rm.mrtNode = mrt({ mask: vec4(0, 0, 0, 0) });
    }
    this.rings = new InstancedMesh(new TorusGeometry(1, FX.ringTube, 5, 96), rm, 64);
    this.rings.count = 0;
    this.rings.visible = false;
    this.rings.frustumCulled = false;
    this.rings.matrixAutoUpdate = false;
    this.rings.name = 'wind-rings';

    // A streak is a soft hairline a few metres long. Its opacity rises and falls over its pass, so
    // none ever appears or vanishes at a fixed point in front of the bike (that read as a jump).
    const lg = new PlaneGeometry(1, 0.03);
    lg.translate(0.5, 0, 0);
    this.life = new InstancedBufferAttribute(new Float32Array(LINES), 1);
    this.life.setUsage(DynamicDrawUsage);
    lg.setAttribute('streak', this.life);
    const lm = new MeshBasicNodeMaterial();
    lm.colorNode = col(FX.windLine);
    const st = uv();
    const along = smoothstep(0.0, 0.35, st.x).mul(smoothstep(1.0, 0.55, st.x));
    const across = float(1).sub(abs(st.y.sub(0.5)).mul(2));
    lm.opacityNode = this.lineAlpha.mul(along).mul(across.mul(across)).mul(attribute('streak', 'float'));
    lm.transparent = true;
    lm.depthWrite = false;
    lm.side = DoubleSide;
    lm.blending = AdditiveBlending;
    if (QUALITY.useMrt) {
      lm.mrtNode = mrt({ mask: vec4(0, 0, 0, 0) });
    }
    this.lines = new InstancedMesh(lg, lm, LINES);
    this.lines.visible = false;
    this.lines.frustumCulled = false;
    this.lines.matrixAutoUpdate = false;
    this.lines.name = 'speed-lines';
    for (let i = 0; i < LINES; i++) this.seeds.push(new Vector3(Math.random(), Math.random(), Math.random()));
  }

  /** Transient boot warm-up flag: keeps speed lines & rings visible for 1 frame so their WebGPU pipelines compile at boot. */
  warmUpFx = false;
  markPassed(r: Ring) { this.passed.add(r); }
  reset() { this.passed.clear(); }

  update(rings: Ring[], cam: Vector3, t: number, rider: Vector3, vel: Vector3, tier: number, glide: number) {
    const d = this.dummy;
    let i = 0;
    for (const r of rings) {
      if (this.passed.has(r)) continue;
      const dist = Math.hypot(r.x - cam.x, r.z - cam.z);
      if (dist > FX.ringFar[1] + 6 || i >= 64) continue;
      d.position.set(r.x, r.y, r.z);
      d.rotation.set(0, 0, t * 0.3 + r.index);
      d.scale.setScalar(r.r * (1 + 0.03 * Math.sin(t * 2 + r.index)));
      d.updateMatrix();
      this.rings.setMatrixAt(i++, d.matrix);
    }
    this.rings.count = i > 0 ? i : (this.warmUpFx ? 1 : 0);
    this.rings.visible = this.rings.count > 0;
    if (i > 0) {
      this.rings.instanceMatrix.clearUpdateRanges();
      this.rings.instanceMatrix.addUpdateRange(0, i * 16);
      this.rings.instanceMatrix.needsUpdate = true;
    }
    // speed lines: only at real speed (past SPEED_LO m/s) or under the cape in a glide
    const sp = vel.length();
    const target = Math.max(Math.min(1, Math.max(0, (sp - SPEED_LO) / 10)) * 0.075, glide * 0.075);
    this.lineAlpha.value += (target - this.lineAlpha.value) * 0.06;
    const showLines = this.lineAlpha.value > 0.002;
    const want = showLines ? 10 + Math.min(1, Math.max(0, (sp - SPEED_LO) / 10)) * 10 + tier * 2 : 0;
    this.active += (want - this.active) * 0.05;
    this.lines.visible = this.warmUpFx || showLines;
    if (!showLines) return;
    if (sp > 0.5) this.dir.copy(vel).divideScalar(sp);
    const dir = this.dir;
    const yaw = Math.atan2(-dir.x, -dir.z);
    for (let k = 0; k < LINES; k++) {
      const s = this.seeds[k];
      const phase = (t * (0.55 + 0.5 * s.x) + s.y) % 1;
      const ang = s.z * Math.PI * 2;
      const rad = 1.8 + s.x * 3.4;
      this.off.set(Math.cos(ang) * rad, 0.5 + Math.abs(Math.sin(ang)) * 1.9, 0).applyAxisAngle(WindFx.UP, yaw);
      d.position.copy(rider).add(this.off).addScaledVector(dir, 17 - phase * 14);
      d.rotation.set(0, yaw + Math.PI / 2, 0);
      d.scale.set(2.2 + sp * 0.08, 1, 1);
      d.updateMatrix();
      this.lines.setMatrixAt(k, d.matrix);
      this.life.setX(k, Math.pow(Math.sin(Math.PI * phase), 1.5) * Math.min(1, Math.max(0, this.active - k)));
    }
    this.lines.count = LINES;
    this.lines.instanceMatrix.needsUpdate = true;
    this.life.needsUpdate = true;
  }
}
