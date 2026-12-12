import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
  AdditiveBlending,
  AmbientLight,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  CanvasTexture,
  Color,
  DirectionalLight,
  Fog,
  Group,
  HemisphereLight,
  Mesh,
  Points,
  PointsMaterial,
  ShaderMaterial,
  SphereGeometry,
  Sprite,
  SpriteMaterial,
  Vector3,
} from "three";
import { clamp, lerp, seededRandom, smoothstep } from "../core";
import { getSkyPalette, getSunDirection } from "./skyPalette";

export interface DayNightProps {
  /** Time of day 0..1 (0 midnight, 0.5 noon). */
  getTime: () => number;
  /** World position the shadow frustum and sky follow. */
  follow: () => Vector3;
  quality: "low" | "high";
}

const SKY_RADIUS = 300;
const LIGHT_DIST = 120;
const SHADOW_HALF = 46;
const STAR_COUNT = 800;
const WHITE = new Color("#ffffff");
const MOON_BLUE = new Color("#8fa6ff");
const NIGHT_FILL = new Color("#5a6cb0");
const NIGHT_GROUND = new Color("#1f1c30");
const DAY_GROUND = new Color("#7a6a52");

/**
 * three r155+ dropped the legacy light scale: a Lambert surface returns
 * albedo * intensity * N.L / PI, so palette intensities written for the old scale rendered
 * everything ~3x too dark and flat. These gains put a sunlit top face at ~0.85 * albedo at noon
 * and shadowed fill around 0.4 * albedo.
 */
const SUN_GAIN = 1.5;
const MOON_GAIN = 2.4;
const HEMI_DAY = 1.3;
const HEMI_NIGHT = 1.15;
const AMB_DAY = 0.45;
const AMB_NIGHT = 0.35;

const skyVert = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = normalize(position);
  vec4 p = modelViewMatrix * vec4(position, 1.0);
  gl_Position = projectionMatrix * p;
}`;

const skyFrag = /* glsl */ `
uniform vec3 uZenith;
uniform vec3 uHorizon;
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform float uSunGlow;
varying vec3 vDir;
void main() {
  float h = clamp(vDir.y, 0.0, 1.0);
  float k = pow(h, 0.55);
  vec3 col = mix(uHorizon, uZenith, k);
  float d = max(dot(normalize(vDir), uSunDir), 0.0);
  float glow = pow(d, 8.0) * 0.45 + pow(d, 64.0) * 0.6;
  col += uSunColor * glow * uSunGlow;
  gl_FragColor = vec4(col, 1.0);
}`;

function discTexture(inner: string, outer: string, hard: boolean): CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d");
  if (!g) return null;
  if (hard) {
    // Pixel-art square disc, like Minecraft.
    g.fillStyle = outer;
    g.fillRect(8, 8, 48, 48);
    g.fillStyle = inner;
    g.fillRect(12, 12, 40, 40);
  } else {
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, inner);
    grad.addColorStop(1, outer);
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
  }
  const tex = new CanvasTexture(c);
  return tex;
}

export default function DayNight({ getTime, follow, quality }: DayNightProps) {
  const scene = useThree((s) => s.scene);
  const camera = useThree((s) => s.camera);

  const objs = useMemo(() => {
    // One shadow-casting key light: the sun by day, re-aimed and tinted as the moon at night.
    const sun = new DirectionalLight("#ffffff", 1);
    sun.shadow.camera.left = -SHADOW_HALF;
    sun.shadow.camera.right = SHADOW_HALF;
    sun.shadow.camera.top = SHADOW_HALF;
    sun.shadow.camera.bottom = -SHADOW_HALF;
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = LIGHT_DIST * 2.2;
    sun.shadow.bias = -0.0004;
    sun.shadow.normalBias = 0.05;
    const hemi = new HemisphereLight("#ffffff", "#3a2e22", 0.4);
    const amb = new AmbientLight("#ffffff", 0.2);
    const fog = new Fog("#0d0d12", 60, 180);
    const skyMat = new ShaderMaterial({
      vertexShader: skyVert,
      fragmentShader: skyFrag,
      side: BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uZenith: { value: new Color() },
        uHorizon: { value: new Color() },
        uSunDir: { value: new Vector3(0, 1, 0) },
        uSunColor: { value: new Color() },
        uSunGlow: { value: 1 },
      },
    });
    const sky = new Mesh(new SphereGeometry(SKY_RADIUS, 24, 16), skyMat);
    sky.frustumCulled = false;
    sky.renderOrder = -10;

    const rnd = seededRandom(77);
    const pos = new Float32Array(STAR_COUNT * 3);
    for (let i = 0; i < STAR_COUNT; i++) {
      // Upper hemisphere biased, full sphere is fine since sky follows camera.
      const u = rnd() * 2 - 1;
      const a = rnd() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      pos[i * 3] = Math.cos(a) * r * SKY_RADIUS * 0.95;
      pos[i * 3 + 1] = u * SKY_RADIUS * 0.95;
      pos[i * 3 + 2] = Math.sin(a) * r * SKY_RADIUS * 0.95;
    }
    const sg = new BufferGeometry();
    sg.setAttribute("position", new BufferAttribute(pos, 3));
    const starMat = new PointsMaterial({
      color: "#F0EAD6",
      size: 2,
      sizeAttenuation: false,
      transparent: true,
      opacity: 0,
      depthWrite: false,
      fog: false,
    });
    const stars = new Points(sg, starMat);
    stars.frustumCulled = false;
    stars.renderOrder = -9;

    const sunTex = discTexture("#fff6d0", "#ffd36a", true);
    const moonTex = discTexture("#e8ecf4", "#aab4cc", true);
    const haloTex = discTexture("rgba(255,230,170,0.9)", "rgba(255,200,120,0)", false);
    const sunSprite = new Sprite(
      new SpriteMaterial({ map: sunTex, transparent: true, depthWrite: false, fog: false, blending: AdditiveBlending }),
    );
    // HDR-bright additive colour so the sun blooms when post-processing is on.
    sunSprite.material.color.setScalar(1.8);
    const haloSprite = new Sprite(
      new SpriteMaterial({ map: haloTex, transparent: true, depthWrite: false, fog: false, blending: AdditiveBlending }),
    );
    const moonSprite = new Sprite(
      new SpriteMaterial({ map: moonTex, transparent: true, depthWrite: false, fog: false }),
    );
    moonSprite.material.color.setScalar(1.3);
    sunSprite.scale.setScalar(40);
    haloSprite.scale.setScalar(170);
    moonSprite.scale.setScalar(28);
    sunSprite.renderOrder = -8;
    haloSprite.renderOrder = -9;
    moonSprite.renderOrder = -8;
    sunSprite.frustumCulled = false;
    haloSprite.frustumCulled = false;
    moonSprite.frustumCulled = false;

    const skyGroup = new Group();
    skyGroup.add(sky, stars, haloSprite, sunSprite, moonSprite);
    return {
      sun, hemi, amb, fog, skyMat, sky, stars, starMat, sunSprite, haloSprite, moonSprite, skyGroup, sunTex, moonTex, haloTex,
    };
  }, []);

  const prevFog = useRef<{ fog: typeof scene.fog; bg: typeof scene.background } | null>(null);
  useEffect(() => {
    prevFog.current = { fog: scene.fog, bg: scene.background };
    scene.fog = objs.fog;
    scene.background = new Color("#0d0d12");
    scene.add(objs.sun, objs.sun.target, objs.hemi, objs.amb, objs.skyGroup);
    return () => {
      scene.remove(objs.sun, objs.sun.target, objs.hemi, objs.amb, objs.skyGroup);
      if (prevFog.current) {
        scene.fog = prevFog.current.fog;
        scene.background = prevFog.current.bg;
      }
      objs.sky.geometry.dispose();
      objs.skyMat.dispose();
      objs.stars.geometry.dispose();
      objs.starMat.dispose();
      objs.sunSprite.material.dispose();
      objs.haloSprite.material.dispose();
      objs.moonSprite.material.dispose();
      objs.sunTex?.dispose();
      objs.moonTex?.dispose();
      objs.haloTex?.dispose();
      objs.sun.shadow.map?.dispose();
    };
  }, [scene, objs]);

  // Quality-dependent shadow setup.
  useEffect(() => {
    const size = quality === "high" ? 2048 : 1024;
    objs.sun.castShadow = quality === "high";
    if (objs.sun.shadow.mapSize.x !== size) {
      objs.sun.shadow.mapSize.set(size, size);
      objs.sun.shadow.map?.dispose();
      objs.sun.shadow.map = null;
    }
  }, [quality, objs]);

  // Models (bike, Steve, year signs) cast shadows from their loaders but never receive any:
  // make them receive so the bike darkens under the sun and sits in Steve's / the cowl's shadow.
  useEffect(() => {
    const high = quality === "high";
    const apply = () => {
      for (const name of ["bike", "player"]) {
        const g = scene.getObjectByName(name);
        if (!g) continue;
        g.traverse((o) => {
          const m = o as Mesh;
          if (m.isMesh) {
            m.receiveShadow = high;
            m.castShadow = high;
          }
        });
      }
    };
    apply();
    // models finish loading asynchronously
    const id = setInterval(apply, 1500);
    return () => clearInterval(id);
  }, [scene, quality]);

  const dir = useMemo(() => new Vector3(), []);
  const hemiSky = useMemo(() => new Color(), []);
  const hemiGround = useMemo(() => new Color(), []);
  const tmp = useMemo(() => new Color(), []);

  useFrame(() => {
    const t = getTime();
    const p = getSkyPalette(t);
    const f = follow();
    getSunDirection(t, dir);

    // 0 at night .. 1 at full day, from the palette's sun strength
    const day = clamp(p.sunIntensity / 1.3, 0, 1);
    // the sun only lights the world once it is actually above the horizon
    const sunUp = smoothstep(-0.02, 0.16, dir.y);
    const moonUp = smoothstep(0.0, 0.2, -dir.y) * clamp(p.moonIntensity / 0.5, 0, 1);
    const useSun = sunUp > 0.001;

    // Key light: sun by day, moon at night, same shadow caster. Snap its target to the shadow
    // texel grid to limit shimmer.
    const snap = (SHADOW_HALF * 2) / (objs.sun.shadow.mapSize.x || 1024);
    const tx = Math.round(f.x / snap) * snap;
    const ty = Math.round(f.y / snap) * snap;
    const tz = Math.round(f.z / snap) * snap;
    const sgn = useSun ? 1 : -1;
    objs.sun.target.position.set(tx, ty, tz);
    objs.sun.position.set(tx + dir.x * LIGHT_DIST * sgn, ty + dir.y * LIGHT_DIST * sgn, tz + dir.z * LIGHT_DIST * sgn);
    objs.sun.target.updateMatrixWorld();
    if (useSun) {
      objs.sun.color.copy(p.sunColor);
      objs.sun.intensity = p.sunIntensity * SUN_GAIN * sunUp;
    } else {
      objs.sun.color.copy(MOON_BLUE);
      objs.sun.intensity = MOON_GAIN * moonUp;
    }
    objs.sun.visible = objs.sun.intensity > 0.01;

    // Fill: warm sky at dawn/dusk, cool moonlight at night, near-white by day so voxel colours
    // stay faithful. Ground bounce lightens the vertical faces.
    tmp.copy(p.zenith).lerp(p.horizon, 0.45).lerp(WHITE, 0.62);
    hemiSky.copy(NIGHT_FILL).lerp(tmp, day);
    hemiGround.copy(NIGHT_GROUND).lerp(DAY_GROUND, day).lerp(p.horizon, 0.12);
    objs.hemi.color.copy(hemiSky);
    objs.hemi.groundColor.copy(hemiGround);
    objs.hemi.intensity = lerp(HEMI_NIGHT, HEMI_DAY, day);
    objs.amb.color.copy(p.horizon).lerp(WHITE, 0.55);
    objs.amb.intensity = lerp(AMB_NIGHT, AMB_DAY, day);

    // Haze: matches the sky horizon so distant terrain melts into it; thicker at dawn/dusk/night.
    objs.fog.color.copy(p.fog).lerp(p.horizon, 0.65);
    objs.fog.near = lerp(14, 55, day);
    objs.fog.far = lerp(115, 215, day);
    // useFrame can run before the passive effect above (or after an HMR cleanup restored null)
    if (!(scene.background instanceof Color)) scene.background = new Color();
    scene.background.copy(p.horizon);
    if (scene.fog !== objs.fog) scene.fog = objs.fog;

    // Sky follows camera.
    objs.skyGroup.position.copy(camera.position);
    const u = objs.skyMat.uniforms;
    (u.uZenith.value as Color).copy(p.zenith);
    (u.uHorizon.value as Color).copy(p.horizon);
    (u.uSunDir.value as Vector3).copy(dir);
    (u.uSunColor.value as Color).copy(p.sunColor);
    u.uSunGlow.value = Math.min(1, p.sunIntensity);

    objs.starMat.opacity = p.starAlpha;
    objs.stars.visible = p.starAlpha > 0.01;
    objs.sunSprite.position.copy(dir).multiplyScalar(SKY_RADIUS * 0.9);
    objs.haloSprite.position.copy(dir).multiplyScalar(SKY_RADIUS * 0.88);
    objs.moonSprite.position.copy(dir).multiplyScalar(-SKY_RADIUS * 0.9);
    objs.sunSprite.visible = dir.y > -0.15;
    objs.haloSprite.visible = dir.y > -0.15;
    (objs.haloSprite.material.color as Color).copy(p.sunColor).multiplyScalar(0.55);
    objs.moonSprite.visible = dir.y < 0.15;
    objs.moonSprite.material.opacity = Math.min(1, p.starAlpha + 0.2);
  });

  return null;
}
