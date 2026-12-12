import { useEffect, useMemo, type RefObject } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Color, MathUtils, Object3D, PerspectiveCamera, Vector3 } from "three";
import { clamp, game } from "../core";
import type { BikeModelHandle } from "../entities";
import type { WorldData } from "../world";
import { ParticlePool } from "./ParticlePool";
import { groundDustColor } from "./groundColor";

export interface BikeEffectsProps {
  bike: RefObject<BikeModelHandle>;
  world: WorldData;
}

const POD_NAMES = [
  "pod_front_left_emitter",
  "pod_front_right_emitter",
  "pod_rear_left_emitter",
  "pod_rear_right_emitter",
] as const;
const FLAME_NAMES = ["flame_left", "flame_right"] as const;

const rnd = Math.random;
const rr = (a: number, b: number) => a + (b - a) * rnd();

/** Bike speed above which hover dust starts / reaches full density. */
const DUST_MIN_SPEED = 1.5;
const DUST_FULL_SPEED = 26;
const LAND_MIN_AIR = 0.25;
const HIT_DROP = 8;

/**
 * Pooled particle effects for the bike, read from `game.bike` each frame:
 * hover dust under the 4 pods (tinted by the block below), drift smoke + sparks, boost flames,
 * landing dust ring, wall-hit sparks. Two pools: normal-blended "soft" (dust, smoke) and
 * additive "glow" (sparks, flames; HDR so they bloom with post-processing on).
 * Must be mounted after GameLoop so the bike model transforms are current.
 */
export default function BikeEffects({ bike, world }: BikeEffectsProps) {
  const size = useThree((s) => s.size);
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);

  const fx = useMemo((): Fx => {
    const soft = new ParticlePool(700, false);
    const glow = new ParticlePool(500, true);
    return {
      soft,
      glow,
      pods: [null, null, null, null] as (Object3D | null)[],
      flames: [null, null] as (Object3D | null)[],
      bound: null as Object3D | null,
      podAcc: [0, 0, 0, 0],
      driftAcc: 0,
      flameAcc: 0,
      wasGrounded: true,
      airSeconds: 0,
      prevSpeed: 0,
      color: new Color(),
      v: new Vector3(),
      v2: new Vector3(),
      back: new Vector3(),
    };
  }, []);

  useEffect(() => {
    scene.add(fx.soft.points, fx.glow.points);
    return () => {
      scene.remove(fx.soft.points, fx.glow.points);
      fx.soft.dispose();
      fx.glow.dispose();
    };
  }, [scene, fx]);

  useFrame((state, delta) => {
    const dt = Math.min(delta, 1 / 20);
    const cam = state.camera as PerspectiveCamera;
    const scale = (size.height * gl.getPixelRatio()) / (2 * Math.tan(MathUtils.degToRad(cam.fov ?? 60) / 2));
    fx.soft.setScale(scale);
    fx.glow.setScale(scale);

    const b = game.bike;
    const handle = bike.current;
    const group = handle?.group;
    const riding = game.mode === "ride" || (game.mode === "paused" && game.resumeMode === "ride");

    if (group && handle?.ready && fx.bound !== group) {
      // bones are named like the geometry file; cache them once the model is in the group
      let ok = true;
      for (let i = 0; i < 4; i++) {
        fx.pods[i] = group.getObjectByName(POD_NAMES[i]) ?? null;
        if (!fx.pods[i]) ok = false;
      }
      for (let i = 0; i < 2; i++) fx.flames[i] = group.getObjectByName(FLAME_NAMES[i]) ?? null;
      if (ok) fx.bound = group;
    }

    if (group && fx.bound === group && game.mode !== "paused" && game.mode !== "loading" && game.mode !== "editor") {
      emit(fx, group, b, world, dt, riding);
    }
    fx.soft.update(game.mode === "paused" ? 0 : dt);
    fx.glow.update(game.mode === "paused" ? 0 : dt);
  });

  return null;
}

interface Fx {
  soft: ParticlePool;
  glow: ParticlePool;
  pods: (Object3D | null)[];
  flames: (Object3D | null)[];
  bound: Object3D | null;
  podAcc: number[];
  driftAcc: number;
  flameAcc: number;
  wasGrounded: boolean;
  airSeconds: number;
  prevSpeed: number;
  color: Color;
  v: Vector3;
  v2: Vector3;
  back: Vector3;
}

function emit(fx: Fx, group: Object3D, b: typeof game.bike, world: WorldData, dt: number, riding: boolean) {
  const speed = Math.abs(b.speed);
  const k = clamp((speed - DUST_MIN_SPEED) / (DUST_FULL_SPEED - DUST_MIN_SPEED), 0, 1);
  groundDustColor(world, b.pos.x, b.pos.y - 0.3, b.pos.z, fx.color);
  const { r, g, b: cb } = fx.color;
  const { soft, glow, v, v2, back } = fx;

  // direction toward the rear of the bike (model +z) and sideways (model +x), in world space
  const m = group.matrixWorld.elements;
  back.set(m[8], m[9], m[10]).normalize();
  v2.set(m[0], m[1], m[2]).normalize();

  // ── landing / hit detection by state transitions ──
  if (!b.grounded) fx.airSeconds += dt;
  if (b.grounded && !fx.wasGrounded && fx.airSeconds > LAND_MIN_AIR && riding) {
    const power = clamp(fx.airSeconds / 1.2, 0.3, 1);
    const n = Math.round(14 + power * 26);
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + rnd() * 0.4;
      const sp = rr(2.5, 6.5) * (0.6 + power * 0.7);
      const cx = Math.cos(a), cz = Math.sin(a);
      soft.spawn(b.pos.x + cx * 0.8, b.pos.y - 0.7, b.pos.z + cz * 1.2, cx * sp, rr(0.6, 1.8), cz * sp, rr(0.55, 1.0), 0.3, 0.9 + power * 0.6, r, g, cb, 0.45, -2, 3);
    }
  }
  if (b.grounded) fx.airSeconds = 0;
  fx.wasGrounded = b.grounded;

  const drop = fx.prevSpeed - speed;
  if (riding && b.grounded && drop > HIT_DROP && fx.prevSpeed > 9) {
    const n = Math.round(clamp(drop * 2, 14, 40));
    const fwdSign = b.speed >= 0 ? -1 : 1; // model +z is the rear
    for (let i = 0; i < n; i++) {
      v.copy(back).multiplyScalar(fwdSign * 1.4).add(b.pos);
      glow.spawn(v.x + rr(-0.5, 0.5), v.y - 0.3 + rr(-0.2, 0.4), v.z + rr(-0.5, 0.5),
        rr(-6, 6), rr(1, 6), rr(-6, 6), rr(0.25, 0.6), 0.18, 0.04, 3.4, 1.6, 0.4, 1, -14, 0.6);
    }
    for (let i = 0; i < 8; i++) {
      soft.spawn(b.pos.x + rr(-0.6, 0.6), b.pos.y - 0.2, b.pos.z + rr(-0.6, 0.6), rr(-1.5, 1.5), rr(0.5, 2), rr(-1.5, 1.5), rr(0.5, 0.9), 0.4, 1.4, 0.45, 0.45, 0.48, 0.55, 0.5, 2);
    }
  }
  fx.prevSpeed = speed;

  // ── hover dust under the 4 pods ──
  if (b.grounded && k > 0) {
    const rate = 6 + k * 38; // per pod, per second
    for (let i = 0; i < 4; i++) {
      const pod = fx.pods[i];
      if (!pod) continue;
      fx.podAcc[i] += rate * dt;
      if (fx.podAcc[i] < 1) continue;
      pod.getWorldPosition(v);
      while (fx.podAcc[i] >= 1) {
        fx.podAcc[i] -= 1;
        const s = rr(0.18, 0.3) + k * 0.14;
        soft.spawn(
          v.x + rr(-0.15, 0.15), v.y - 0.1, v.z + rr(-0.15, 0.15),
          b.vel.x * 0.25 + back.x * speed * 0.12 + rr(-0.9, 0.9), rr(0.4, 1.3), b.vel.z * 0.25 + back.z * speed * 0.12 + rr(-0.9, 0.9),
          rr(0.4, 0.75), s, s * 2.4, r, g, cb, 0.2 + k * 0.16, -0.8, 1.8,
        );
      }
    }
  }

  // ── drift smoke + sparks from the rear pods ──
  if (b.drifting && b.grounded && speed > 6) {
    fx.driftAcc += dt * 40;
    while (fx.driftAcc >= 1) {
      fx.driftAcc -= 1;
      const rear = fx.pods[2 + ((rnd() * 2) | 0)];
      if (!rear) break;
      rear.getWorldPosition(v);
      soft.spawn(v.x, v.y, v.z, rr(-0.6, 0.6), rr(0.5, 1.4), rr(-0.6, 0.6), rr(0.6, 1.0), 0.28, 1.2, 0.6, 0.6, 0.64, 0.3, 0.2, 1.2);
      if (rnd() < 0.55) {
        const side = v2.x * (rnd() < 0.5 ? -1 : 1);
        glow.spawn(v.x, v.y + 0.05, v.z, side * rr(1, 3) + b.vel.x * 0.1 + back.x * rr(1, 4), rr(1, 3.5), v2.z * rr(-2, 2) + back.z * rr(1, 4),
          rr(0.22, 0.45), 0.17, 0.04, 3.6, 1.7, 0.45, 1, -12, 0.4);
      }
    }
  } else {
    fx.driftAcc = 0;
  }

  // ── thruster flame: boost jets, fainter trail under heavy throttle ──
  const thr = b.boosting ? 1 : b.throttleVisual > 0.6 && riding ? (b.throttleVisual - 0.6) * 0.5 : 0;
  if (thr > 0) {
    fx.flameAcc += dt * (b.boosting ? 120 : 30 * thr * 2);
    while (fx.flameAcc >= 1) {
      fx.flameAcc -= 1;
      const f = fx.flames[(rnd() * 2) | 0];
      if (!f) break;
      f.getWorldPosition(v);
      v.addScaledVector(back, 0.35);
      const jet = b.boosting ? rr(7, 12) : rr(2, 4);
      glow.spawn(
        v.x + rr(-0.05, 0.05), v.y + rr(-0.05, 0.05), v.z + rr(-0.05, 0.05),
        b.vel.x * 0.6 + back.x * jet + rr(-0.4, 0.4), b.vel.y * 0.6 + back.y * jet + rr(-0.3, 0.3), b.vel.z * 0.6 + back.z * jet + rr(-0.4, 0.4),
        b.boosting ? rr(0.22, 0.42) : rr(0.15, 0.25), b.boosting ? 0.27 : 0.18, 0.04,
        b.boosting ? 2.6 : 1.8, b.boosting ? rr(0.9, 1.3) : 0.8, 0.25, 0.9, 0, 1.5,
      );
    }
  } else {
    fx.flameAcc = 0;
  }
}
