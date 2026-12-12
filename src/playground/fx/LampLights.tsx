import { useEffect, useMemo } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
  AdditiveBlending,
  CanvasTexture,
  Color,
  Group,
  InstancedMesh,
  Object3D,
  PlaneGeometry,
  PointLight,
  ShaderMaterial,
  Vector3,
} from "three";
import { clamp, damp, game, smoothstep } from "../core";
import { getSkyPalette } from "../env";
import { BLOCKS, isSolidAt, type WorldData } from "../world";

export interface LampLightsProps {
  world: WorldData;
  /** World position of the active vehicle / player (lights go to the lamps nearest to it and the camera). */
  follow: () => Vector3;
  /** Real lights are costly: "low" gets glow sprites only. */
  quality: "low" | "high";
}

const POOL = 12;
const LIGHT_DISTANCE = 14;
const LIGHT_DECAY = 2;
const LIGHT_COLOR = "#FFC46B";
/** candela-ish: a lit road surface ~3 m below the lamp should read ~0.7 * albedo. */
const LIGHT_INTENSITY = 85;
const GLOW_RANGE = 120;
const MAX_GLOW = 512;
const SCAN_PER_FRAME = 6;

const glowVert = /* glsl */ `
varying vec2 vUv;
varying float vNear;
uniform float uSize;
void main() {
  vUv = uv;
  vec4 mv = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
  // up close the halo would swallow the screen: fade it out inside ~9 blocks
  vNear = smoothstep(2.0, 9.0, -mv.z);
  // pull the quad in front of its own lamp block, which would otherwise hide most of it
  mv.z += 1.0;
  mv.xy += position.xy * uSize;
  gl_Position = projectionMatrix * mv;
}`;
const glowFrag = /* glsl */ `
uniform sampler2D uMap;
uniform vec3 uColor;
uniform float uAlpha;
varying vec2 vUv;
varying float vNear;
void main() {
  float a = pow(texture2D(uMap, vUv).a, 1.4) * uAlpha * vNear;
  gl_FragColor = vec4(uColor * a, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

function glowTexture(): CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d");
  if (!g) return null;
  const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  grad.addColorStop(0, "rgba(255,255,255,1)");
  grad.addColorStop(0.18, "rgba(255,255,255,0.75)");
  grad.addColorStop(0.5, "rgba(255,255,255,0.18)");
  grad.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = grad;
  g.fillRect(0, 0, 64, 64);
  return new CanvasTexture(c);
}

interface Slot {
  light: PointLight;
  lamp: number;
  k: number;
}

/**
 * Night lamp lighting:
 *  - the world is scanned for emissive blocks (lamp, torch_light) once, and incrementally
 *    afterwards so editor changes are picked up;
 *  - a fixed pool of PointLights is re-assigned every frame to the lamps nearest the vehicle,
 *    with per-slot fades so swapping lamps never pops;
 *  - every lamp within 120 m also gets an additive glow sprite from one InstancedMesh.
 * Intensity follows the night factor (0 by day, where the lights are hidden entirely).
 */
export default function LampLights({ world, follow, quality }: LampLightsProps) {
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);

  const ctx = useMemo(() => {
    const emissiveIds = new Uint8Array(256);
    for (const b of BLOCKS) if ((b.emissive ?? 0) > 0) emissiveIds[b.id] = 1;

    const group = new Group();
    group.name = "lamp-lights";
    const slots: Slot[] = [];
    for (let i = 0; i < POOL; i++) {
      const light = new PointLight(LIGHT_COLOR, 0, LIGHT_DISTANCE, LIGHT_DECAY);
      light.castShadow = false;
      light.visible = false;
      group.add(light);
      slots.push({ light, lamp: -1, k: 0 });
    }

    const tex = glowTexture();
    const mat = new ShaderMaterial({
      vertexShader: glowVert,
      fragmentShader: glowFrag,
      uniforms: {
        uMap: { value: tex },
        uColor: { value: new Color(2.4, 1.55, 0.7) },
        uAlpha: { value: 0 },
        uSize: { value: 3 },
      },
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      fog: false,
    });
    const glow = new InstancedMesh(new PlaneGeometry(1, 1), mat, MAX_GLOW);
    glow.frustumCulled = false;
    glow.renderOrder = 16;
    glow.count = 0;
    group.add(glow);

    return {
      emissiveIds,
      group,
      slots,
      glow,
      mat,
      tex,
      // lamps: flat x,y,z of each light-emitting block centre
      lampPos: new Float32Array(0),
      lampCount: 0,
      perChunk: new Map<string, number[]>(),
      chunkKeys: [] as string[],
      scanCursor: 0,
      dirtyList: false,
      // top-K nearest scratch
      nearIdx: new Int32Array(POOL),
      nearD: new Float32Array(POOL),
      dummy: new Object3D(),
      tint: new Color(LIGHT_COLOR),
      indoor: 0,
      warmed: false,
    };
  }, []);

  /** Collect emissive block centres of one chunk; returns true if the list changed. */
  const scanChunk = (key: string): boolean => {
    const chunk = world.chunks.get(key);
    const found: number[] = [];
    if (chunk) {
      const blocks = chunk.blocks;
      const ids = ctx.emissiveIds;
      const ox = chunk.cx * 16, oy = chunk.cy * 16, oz = chunk.cz * 16;
      for (let i = 0; i < 4096; i++) {
        if (ids[blocks[i]] === 1) found.push(ox + (i & 15) + 0.5, oy + (i >> 8) + 0.5, oz + ((i >> 4) & 15) + 0.5);
      }
    }
    const prev = ctx.perChunk.get(key);
    if (!prev && found.length === 0) return false;
    if (prev && prev.length === found.length && prev.every((v, i) => v === found[i])) return false;
    if (found.length) ctx.perChunk.set(key, found);
    else ctx.perChunk.delete(key);
    return true;
  };

  const rebuildFlat = () => {
    let n = 0;
    ctx.perChunk.forEach((a) => (n += a.length));
    const flat = new Float32Array(n);
    let o = 0;
    ctx.perChunk.forEach((a) => {
      flat.set(a, o);
      o += a.length;
    });
    ctx.lampPos = flat;
    ctx.lampCount = n / 3;
    // eslint-disable-next-line no-undef -- inlined by Next at build time
    if (process.env.NODE_ENV !== "production") (window as unknown as { __pgLamps?: Float32Array }).__pgLamps = flat;
    // lamp indices changed under the slots: drop assignments, they re-fade in
    for (const s of ctx.slots) {
      s.lamp = -1;
      s.k = 0;
    }
  };

  // full scan on world change
  useEffect(() => {
    ctx.perChunk.clear();
    ctx.chunkKeys = Array.from(world.chunks.keys());
    ctx.chunkKeys.forEach((k) => scanChunk(k));
    rebuildFlat();
    ctx.scanCursor = 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [world]);

  useEffect(() => {
    scene.add(ctx.group);
    return () => {
      scene.remove(ctx.group);
      ctx.glow.geometry.dispose();
      ctx.mat.dispose();
      ctx.tex?.dispose();
      ctx.glow.dispose();
    };
  }, [scene, ctx]);

  useFrame((_s, delta) => {
    const dt = Math.min(delta, 1 / 20);

    // Pre-compile the lit materials with the full light pool once (first frame of play), so the first
    // dusk / tunnel entry does not stall on a shader compile. Visibility is reset below.
    if (!ctx.warmed && quality === "high" && (game.mode === "walk" || game.mode === "ride")) {
      ctx.warmed = true;
      for (const sl of ctx.slots) sl.light.visible = true;
      gl.compile(scene, camera);
    }

    // incremental re-scan so edits (editor, runtime changes) show up
    if (world.chunks.size !== ctx.chunkKeys.length) ctx.chunkKeys = Array.from(world.chunks.keys());
    let changed = false;
    for (let n = 0; n < SCAN_PER_FRAME && ctx.chunkKeys.length; n++) {
      ctx.scanCursor = (ctx.scanCursor + 1) % ctx.chunkKeys.length;
      if (scanChunk(ctx.chunkKeys[ctx.scanCursor])) changed = true;
    }
    if (changed) rebuildFlat();

    const p = getSkyPalette(game.timeOfDay);
    // 0 by day .. 1 in full night (partly on at dawn/dusk)
    const f = follow();
    const cp = camera.position;
    // Roof overhead (tunnel, bridge underside): the lamps run in daylight too.
    let roofed = 0;
    for (let dy = 2; dy <= 9; dy++) {
      if (isSolidAt(world, f.x, f.y + dy, f.z)) {
        roofed = 1;
        break;
      }
    }
    ctx.indoor = damp(ctx.indoor, roofed, roofed ? 6 : 2.5, dt);
    const night = Math.max(1 - smoothstep(0.05, 1.0, p.sunIntensity), ctx.indoor * 0.9);
    const lamps = ctx.lampPos;
    const n = ctx.lampCount;

    // ── glow sprites: every lamp within range of the camera ──
    const glow = ctx.glow;
    const u = ctx.mat.uniforms;
    u.uAlpha.value = 0.1 + night * 0.7;
    u.uSize.value = 1.4 + night * 1.8;
    let g = 0;
    const r2 = GLOW_RANGE * GLOW_RANGE;
    const dummy = ctx.dummy;
    for (let i = 0; i < n && g < MAX_GLOW; i++) {
      const x = lamps[i * 3], y = lamps[i * 3 + 1], z = lamps[i * 3 + 2];
      const dx = x - cp.x, dy = y - cp.y, dz = z - cp.z;
      if (dx * dx + dy * dy + dz * dz > r2) continue;
      dummy.position.set(x, y + 0.1, z);
      dummy.updateMatrix();
      glow.setMatrixAt(g++, dummy.matrix);
    }
    glow.count = g;
    glow.instanceMatrix.needsUpdate = true;
    glow.visible = g > 0;

    // ── real lights ──
    const active = quality === "high" && night > 0.02 && n > 0;
    const nearIdx = ctx.nearIdx;
    const nearD = ctx.nearD;
    let found = 0;
    if (active) {
      // reference: vehicle, pulled halfway toward the camera so lamps behind it stay lit too
      const rx = (f.x + cp.x) * 0.5, ry = (f.y + cp.y) * 0.5, rz = (f.z + cp.z) * 0.5;
      for (let i = 0; i < n; i++) {
        const dx = lamps[i * 3] - rx, dy = lamps[i * 3 + 1] - ry, dz = lamps[i * 3 + 2] - rz;
        const d = dx * dx + dy * dy + dz * dz;
        if (found === POOL && d >= nearD[found - 1]) continue;
        let j = found < POOL ? found++ : POOL - 1;
        while (j > 0 && nearD[j - 1] > d) {
          nearD[j] = nearD[j - 1];
          nearIdx[j] = nearIdx[j - 1];
          j--;
        }
        nearD[j] = d;
        nearIdx[j] = i;
      }
    }
    const slots = ctx.slots;
    // fade out slots whose lamp is no longer among the nearest
    for (const s of slots) {
      if (s.lamp < 0) continue;
      let keep = false;
      for (let j = 0; j < found; j++) if (nearIdx[j] === s.lamp) { keep = true; break; }
      s.k = damp(s.k, keep && active ? 1 : 0, 7, dt);
      if (!keep && s.k < 0.03) s.lamp = -1;
    }
    // hand free slots to nearest lamps that have none
    for (let j = 0; j < found; j++) {
      const lamp = nearIdx[j];
      let has = false;
      for (const s of slots) if (s.lamp === lamp) { has = true; break; }
      if (has) continue;
      for (const s of slots) {
        if (s.lamp >= 0) continue;
        s.lamp = lamp;
        s.k = 0;
        s.light.position.set(lamps[lamp * 3], lamps[lamp * 3 + 1] - 0.15, lamps[lamp * 3 + 2]);
        break;
      }
    }
    // Toggling `visible` changes the light count and recompiles the lit materials, so the whole pool
    // is shown while any lamp is lit and hidden entirely otherwise (by day).
    let anyOn = false;
    for (const s of slots) if (s.lamp >= 0 && s.k > 0.01) anyOn = true;
    for (const s of slots) {
      s.light.visible = anyOn;
      s.light.intensity = s.lamp >= 0 ? LIGHT_INTENSITY * night * clamp(s.k, 0, 1) : 0;
    }
  });

  return null;
}
