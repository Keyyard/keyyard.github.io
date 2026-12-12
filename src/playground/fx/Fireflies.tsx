import { useEffect, useMemo } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  MathUtils,
  PerspectiveCamera,
  Points,
  ShaderMaterial,
  Vector3,
} from "three";
import { game, smoothstep } from "../core";
import { getSkyPalette } from "../env";
import { BLOCK, groundHeight, type WorldData } from "../world";

export interface FirefliesProps {
  world: WorldData;
  follow: () => Vector3;
}

const COUNT = 72;
const RADIUS = 34;
const ATTEMPTS_PER_FRAME = 10;

const vert = /* glsl */ `
attribute float aPhase;
uniform float uTime;
uniform float uScale;
uniform float uNight;
varying float vA;
void main() {
  vec3 p = position;
  p.x += sin(uTime * 0.7 + aPhase * 6.28) * 0.6;
  p.y += sin(uTime * 1.1 + aPhase * 17.0) * 0.35;
  p.z += cos(uTime * 0.6 + aPhase * 11.0) * 0.6;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;
  float blink = smoothstep(0.35, 0.95, 0.5 + 0.5 * sin(uTime * 1.6 + aPhase * 40.0));
  vA = blink * uNight;
  gl_PointSize = 0.11 * uScale / max(0.1, -mv.z);
}`;
const frag = /* glsl */ `
varying float vA;
void main() {
  gl_FragColor = vec4(vec3(2.2, 2.4, 0.7), vA);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/**
 * Night fireflies: a small pooled Points cloud that is kept around the player, recycled onto
 * grass blocks (checked against the world). Bobbing and blinking live in the vertex shader, so
 * the CPU only re-seats a few fireflies per frame.
 */
export default function Fireflies({ world, follow }: FirefliesProps) {
  const scene = useThree((s) => s.scene);
  const size = useThree((s) => s.size);
  const gl = useThree((s) => s.gl);

  const ctx = useMemo(() => {
    const pos = new Float32Array(COUNT * 3);
    const phase = new Float32Array(COUNT);
    const valid = new Uint8Array(COUNT);
    for (let i = 0; i < COUNT; i++) {
      phase[i] = Math.random();
      pos[i * 3 + 1] = -1000;
    }
    const aPos = new BufferAttribute(pos, 3).setUsage(DynamicDrawUsage);
    const geo = new BufferGeometry();
    geo.setAttribute("position", aPos);
    geo.setAttribute("aPhase", new BufferAttribute(phase, 1));
    const mat = new ShaderMaterial({
      vertexShader: vert,
      fragmentShader: frag,
      uniforms: { uTime: { value: 0 }, uScale: { value: 600 }, uNight: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      fog: false,
    });
    const points = new Points(geo, mat);
    points.frustumCulled = false;
    points.renderOrder = 18;
    return { geo, mat, points, pos, aPos, valid, cursor: 0 };
  }, []);

  useEffect(() => {
    scene.add(ctx.points);
    return () => {
      scene.remove(ctx.points);
      ctx.geo.dispose();
      ctx.mat.dispose();
    };
  }, [scene, ctx]);

  useFrame((state) => {
    const p = getSkyPalette(game.timeOfDay);
    const night = 1 - smoothstep(0.0, 0.5, p.sunIntensity);
    const u = ctx.mat.uniforms;
    u.uNight.value = night;
    ctx.points.visible = night > 0.03;
    if (!ctx.points.visible) return;
    u.uTime.value = state.clock.elapsedTime;
    const cam = state.camera as PerspectiveCamera;
    u.uScale.value = (size.height * gl.getPixelRatio()) / (2 * Math.tan(MathUtils.degToRad(cam.fov ?? 60) / 2));

    const f = follow();
    const { pos, valid } = ctx;
    // drop fireflies that fell out of range, then try to re-seat a few on grass
    let tries = ATTEMPTS_PER_FRAME;
    for (let n = 0; n < COUNT && tries > 0; n++) {
      const i = ctx.cursor;
      ctx.cursor = (i + 1) % COUNT;
      const dx = pos[i * 3] - f.x, dz = pos[i * 3 + 2] - f.z;
      if (valid[i] && dx * dx + dz * dz < RADIUS * RADIUS) continue;
      tries--;
      const a = Math.random() * Math.PI * 2;
      const r = 3 + Math.sqrt(Math.random()) * (RADIUS - 5);
      const x = f.x + Math.cos(a) * r;
      const z = f.z + Math.sin(a) * r;
      const gy = groundHeight(world, x, z, f.y + 8, 24);
      if (gy === -Infinity) { valid[i] = 0; pos[i * 3 + 1] = -1000; ctx.aPos.needsUpdate = true; continue; }
      if (world.get(Math.floor(x), Math.floor(gy - 0.5), Math.floor(z)) !== BLOCK.grass.id) { valid[i] = 0; pos[i * 3 + 1] = -1000; ctx.aPos.needsUpdate = true; continue; }
      pos[i * 3] = x;
      pos[i * 3 + 1] = gy + 0.5 + Math.random() * 1.9;
      pos[i * 3 + 2] = z;
      valid[i] = 1;
      ctx.aPos.needsUpdate = true;
    }
  });

  return null;
}
