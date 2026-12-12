import { useEffect, useMemo } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  DynamicDrawUsage,
  LineSegments,
  ShaderMaterial,
} from "three";
import { clamp, game, smoothstep } from "../core";

const COUNT = 56;
const NEAR = 1.5;
const FAR = 38;

const vert = /* glsl */ `
attribute float aA;
varying float vA;
void main() {
  vA = aA;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;
const frag = /* glsl */ `
uniform float uOpacity;
varying float vA;
void main() {
  gl_FragColor = vec4(vec3(1.4, 1.5, 1.6), vA * uOpacity);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

/**
 * Wind streaks: thin lines in camera space that rush past toward the camera when the bike is
 * fast (and boosting). The lines are children of the camera, so there is no per-frame world
 * transform work; length and opacity scale with speed.
 */
export default function SpeedLines() {
  const camera = useThree((s) => s.camera);
  const scene = useThree((s) => s.scene);

  const ctx = useMemo(() => {
    const pos = new Float32Array(COUNT * 2 * 3);
    const alpha = new Float32Array(COUNT * 2);
    const aPos = new BufferAttribute(pos, 3).setUsage(DynamicDrawUsage);
    const aAlpha = new BufferAttribute(alpha, 1);
    const geo = new BufferGeometry();
    geo.setAttribute("position", aPos);
    geo.setAttribute("aA", aAlpha);
    const mat = new ShaderMaterial({
      vertexShader: vert,
      fragmentShader: frag,
      uniforms: { uOpacity: { value: 0 } },
      transparent: true,
      depthWrite: false,
      blending: AdditiveBlending,
      fog: false,
    });
    const lines = new LineSegments(geo, mat);
    lines.frustumCulled = false;
    lines.renderOrder = 30;
    // per streak: angle, radius, depth, speed factor
    const st = new Float32Array(COUNT * 4);
    for (let i = 0; i < COUNT; i++) {
      st[i * 4] = Math.random() * Math.PI * 2;
      st[i * 4 + 1] = 1.7 + Math.random() * 4.5;
      st[i * 4 + 2] = -(NEAR + Math.random() * (FAR - NEAR));
      st[i * 4 + 3] = 0.8 + Math.random() * 0.5;
      alpha[i * 2] = 0; // tail
      alpha[i * 2 + 1] = 1; // head
    }
    return { geo, mat, lines, pos, aPos, st };
  }, []);

  useEffect(() => {
    // the camera must be part of the scene graph to carry children
    if (!camera.parent) scene.add(camera);
    camera.add(ctx.lines);
    return () => {
      camera.remove(ctx.lines);
      ctx.geo.dispose();
      ctx.mat.dispose();
    };
  }, [camera, scene, ctx]);

  useFrame((_s, delta) => {
    if (game.mode !== "ride") {
      ctx.lines.visible = false;
      return;
    }
    const dt = Math.min(delta, 1 / 20);
    const sp = Math.abs(game.bike.speed);
    const k = smoothstep(15, 38, sp) * (game.bike.boosting ? 1 : 0.7);
    ctx.mat.uniforms.uOpacity.value = clamp(k, 0, 1) * 0.45;
    ctx.lines.visible = k > 0.02;
    if (!ctx.lines.visible) return;
    const { st, pos } = ctx;
    const len = 0.6 + sp * 0.22;
    const rush = sp * 1.1 + 14;
    for (let i = 0; i < COUNT; i++) {
      let z = st[i * 4 + 2] + rush * st[i * 4 + 3] * dt;
      if (z > -NEAR) {
        z = -(FAR - Math.random() * 6);
        st[i * 4] = Math.random() * Math.PI * 2;
        st[i * 4 + 1] = 1.7 + Math.random() * 4.5;
      }
      st[i * 4 + 2] = z;
      const a = st[i * 4];
      const r = st[i * 4 + 1];
      const x = Math.cos(a) * r * 1.5; // wider than tall: the screen is landscape
      const y = Math.sin(a) * r * 0.85;
      const o = i * 6;
      pos[o] = x; pos[o + 1] = y; pos[o + 2] = z - len; // tail (farther)
      pos[o + 3] = x; pos[o + 4] = y; pos[o + 5] = Math.min(z, -0.3); // head
    }
    ctx.aPos.needsUpdate = true;
  });

  return null;
}
