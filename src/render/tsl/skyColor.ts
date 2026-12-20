// skyColor(dir): one function drives the background, stone shadow fill and haze (GAME_DESIGN §1.4).
// 13-stop LUT, interpolated in sRGB with monotone cubic, converted to linear, indexed by sqrt(e/90).
import { DataTexture, RGBAFormat, HalfFloatType, LinearFilter, ClampToEdgeWrapping, DataUtils, TextureLoader, SRGBColorSpace } from 'three/webgpu';
import {
  Fn, texture, vec2, vec3, float, uniform, frameGroup, asin, clamp, sqrt, saturate, atan, smoothstep, mix, fwidth, abs, max, normalize, sin,
} from 'three/tsl';
import { SKY, SKY_STOPS } from '../../config/look';
import { monotoneCubic, hexToRgb, srgbToLinear } from '../../core/math';
import { col } from './palette';
// The cumulus relief and its self-shadow are baked into one angular panorama.
const clouds = new TextureLoader().load(import.meta.env.BASE_URL + 'assets/cumulus.webp');
clouds.colorSpace = SRGBColorSpace;

/* eslint-disable @typescript-eslint/no-explicit-any */
type N = any;

function buildLut(): DataTexture {
  const n = SKY.lutSize;
  const xs = SKY_STOPS.map((s) => s[0]);
  const ch = [0, 1, 2].map((k) => monotoneCubic(xs, SKY_STOPS.map((s) => hexToRgb(s[1])[k])));
  const data = new Uint16Array(n * 4);
  for (let i = 0; i < n; i++) {
    const t = i / (n - 1);
    const e = 90 * t * t;
    for (let k = 0; k < 3; k++) data[i * 4 + k] = DataUtils.toHalfFloat(srgbToLinear(Math.min(1, Math.max(0, ch[k](e)))));
    data[i * 4 + 3] = DataUtils.toHalfFloat(1);
  }
  const tex = new DataTexture(data, n, 1, RGBAFormat, HalfFloatType);
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearFilter;
  tex.wrapS = tex.wrapT = ClampToEdgeWrapping;
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}

export const skyLut = buildLut();
export const skyUniforms = {
  /** Azimuth of the Citadel from the camera (rad, 0 = -Z, + = toward +X). */
  citadelAz: uniform(-0.05).setGroup(frameGroup),
  camY: uniform(0).setGroup(frameGroup),
  time: uniform(0).setGroup(frameGroup),
};

const RAD2DEG = 180 / Math.PI;

/** Elevation in degrees of a unit direction. */
export const elevDeg = Fn(([dir]: [N]) => asin(clamp(dir.y, -1, 1)).mul(RAD2DEG));

/** Pure gradient sky colour (linear). skyLut has no mipmaps, so explicit level(0) is exact and safe inside branches. */
export const skyColor = Fn(([dir]: [N]) => {
  const e = elevDeg(dir);
  const t = sqrt(saturate(e.div(90)));
  const u = t.mul((SKY.lutSize - 1) / SKY.lutSize).add(0.5 / SKY.lutSize);
  return texture(skyLut, vec2(u, 0.5)).level(float(0)).rgb;
});

/** Sky colour with the elevation clamped to a window (stone shadow fill). */
export const skyColorClamped = Fn(([dir, lo, hi]: [N, N, N]) => {
  const e = clamp(elevDeg(dir), lo, hi);
  const t = sqrt(saturate(e.div(90)));
  const u = t.mul((SKY.lutSize - 1) / SKY.lutSize).add(0.5 / SKY.lutSize);
  return texture(skyLut, vec2(u, 0.5)).level(float(0)).rgb;
});

/**
 * Where the far meadow dissolves. Shared by the terrain's aerial term and the backdrop under the
 * foothills, so wherever the terrain mesh ends the picture continues in exactly the same paint.
 */
export const farMeadowColor = Fn(([dir]: [N]) => {
  const floorY = Math.sin((0.5 * Math.PI) / 180);
  const d = normalize(vec3(dir.x, max(dir.y, floorY), dir.z));
  return mix(col(SKY.farMeadow), skyColor(d), 0.14);
});

/**
 * Background: gradient + illuminated cumulus, and valley floor below the horizon line. The alpine range
 * and the spruce are real geometry now (objects/Mountains, objects/PineForest); nothing is painted
 * into the sky that could double them.
 */
export const skyBackground = Fn(([dirIn]: [N]) => {
  const dir = dirIn.normalize();
  const e = elevDeg(dir);
  const phi = atan(dir.x, dir.z.negate());
  const baseCol = skyColor(dir).toVar();
  // The banks cross 192° at 24 texels per degree. Use direction rather than screen UV
  // so a turn reveals new clouds. High wisps drift a little faster than the shelf below.
  const phase = skyUniforms.time.mul(0.021);
  const drift = sin(phase).mul(e.mul(0.041).add(0.9));
  const az = phi.mul(RAD2DEG).sub(drift);
  const billow = sin(phase.mul(2.7).add(az.mul(0.29))).mul(0.12);
  const cloud = texture(clouds, vec2(az.add(110).div(192), e.add(billow).mul(24 / 896)));
  const clear = smoothstep(0.055, 0.19, abs(phi.sub(skyUniforms.citadelAz)));
  baseCol.assign(mix(baseCol, cloud.rgb, cloud.a.mul(clear)));

  // everything below the horizon line is valley floor, never bare haze: pale where it is far,
  // deepening to plain sunlit meadow where a near crest cuts across it
  const fw = max(fwidth(e), 0.0005);
  const foot = skyUniforms.camY.mul(-0.006).add(SKY.floorFoot);
  const floorCol = mix(farMeadowColor(dir), col(SKY.valleyFloor), smoothstep(0.1, 1.5, foot.sub(e)));
  baseCol.assign(mix(baseCol, floorCol, saturate(foot.sub(e).div(fw))));
  return baseCol;
});

export const vec3Zero = vec3(0, 0, 0);
