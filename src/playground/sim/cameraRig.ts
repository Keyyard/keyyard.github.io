import { Vector3, type Camera, type PerspectiveCamera } from "three";
import { clamp, wrapAngle, type BikeState, type PlayerState } from "../core";
import { raycastVoxel, type WorldData } from "../world";

/**
 * Every camera tunable in one place. Distances in blocks, angles in radians.
 * `*Omega` values are natural frequencies (1/s) of critically damped springs:
 * the spring covers ~95% of a step change in 4.7 / omega seconds, starting
 * and stopping without overshoot, identically at any frame rate.
 */
export const CAMERA_TUNING = {
  // ride (chase)
  rideDistance: 5.5,
  rideDistancePerSpeed: 0.08,
  /** Camera falls back while accelerating: (speed - smoothedSpeed) * this. */
  rideAccelPull: 0.12,
  rideAccelPullMax: 1.5,
  rideBoostExtra: 0.6,
  rideSpeedSmoothLambda: 2.5,
  ridePivotHeight: 1.0,
  ridePitch: 0.2,
  rideAirPitch: 0.08,
  rideLookAhead: 3.5,
  /** Lateral: how fast the chase yaw swings after the heading. */
  rideYawOmega: 5,
  /** Longitudinal: how fast the chase distance follows speed / accel / boost changes. */
  rideDistOmega: 4,
  /** Vertical: pivot height spring (hides hover bob, ramps, landings). */
  ridePivotYOmega: 9,
  /** Chase pitch (air pitch, orbit) spring. */
  ridePitchOmega: 6,
  /** How much the chase yaw follows the velocity direction instead of the nose (drift swing). */
  rideVelocityYawBlend: 0.45,
  /** Velocity blend fades in between these speeds (m/s). */
  rideVelocityYawMinSpeed: 3,
  rideVelocityYawFullSpeed: 8,
  /** Look target (relative to the pivot) spring. */
  lookOmega: 10,
  /** Recentre the orbit after this long without mouse input... */
  recenterDelay: 1.0,
  /** ...with this spring (~1.5 s to settle)... */
  recenterOmega: 3.2,
  /** ...only while moving faster than this. */
  recenterMinSpeed: 3,
  // walk (orbit)
  walkDistance: 4.5,
  walkPivotHeight: 0.65,
  walkPivotYOmega: 14,
  walkDistOmega: 6,
  pitchMin: -0.2,
  pitchMax: 1.2,
  // shared
  /** Mount / dismount: blend from the old view to the new one over this long (s). */
  transitionTime: 0.6,
  collisionPad: 0.3,
  minDistance: 0.8,
  fovBase: 60,
  fovMax: 75,
  fovSpeedMin: 6,
  fovSpeedMax: 42,
  fovBoostKick: 3,
  fovOmega: 4,
  /** Shake amplitude at full trauma (blocks). */
  shakeMax: 0.12,
  shakeDecay: 3.5,
  boostShakeFloor: 0.25,
};

export type CameraMode = "walk" | "ride";

/** One critically damped spring value (exact closed-form step, any dt). */
interface Spring {
  x: number;
  v: number;
}
const spring = (x = 0): Spring => ({ x, v: 0 });

function springTo(s: Spring, target: number, omega: number, dt: number) {
  const e = s.x - target;
  const k = Math.exp(-omega * dt);
  const t = (s.v + omega * e) * dt;
  s.v = (s.v - omega * t) * k;
  s.x = target + (e + t) * k;
}

/** Angle spring: follows the shortest way round. */
function springAngle(s: Spring, target: number, omega: number, dt: number) {
  const tgt = s.x + wrapAngle(target - s.x);
  springTo(s, tgt, omega, dt);
  s.x = wrapAngle(s.x);
}

const snapTo = (s: Spring, x: number) => {
  s.x = x;
  s.v = 0;
};

const smootherstep = (t: number) => {
  const u = clamp(t, 0, 1);
  return u * u * u * (u * (u * 6 - 15) + 10);
};

const pivot = new Vector3();
const back = new Vector3();
const look = new Vector3();
const camPos = new Vector3();
const offs = new Vector3();
const lookOffs = new Vector3();

/**
 * Third-person camera: orbit when walking, speed-reactive chase cam when
 * riding. Evaluated once per rendered frame from the interpolated bike /
 * player poses. Owns the effective camera yaw/pitch (copy them into
 * game.camYaw / game.camPitch after update; walk physics reads camYaw).
 */
export class CameraRig {
  /** Effective look yaw (0 looks toward -z) and orbit pitch (+ = camera above, looking down). */
  yaw = Math.PI;
  pitch = 0.35;
  /** Chase heading (lateral spring) and orbit offsets on top of it. */
  private base = spring(Math.PI);
  private yawOff = spring();
  private pitchOff = spring();
  private ridePitch = spring(0.2);
  private dist = spring(4.5);
  private pivotY = spring();
  private lookX = spring();
  private lookY = spring();
  private lookZ = spring();
  private fov = spring(60);
  private lookIdle = 0;
  private smoothSpeed = 0;
  private trauma = 0;
  private mode: CameraMode = "walk";
  private needsSnap = true;
  /** Transition blend: offsets (camera and look, relative to the pivot) captured at the switch. */
  private blendT = 1;
  private readonly fromOffs = new Vector3();
  private readonly fromLook = new Vector3();
  private readonly lastCam = new Vector3();
  private readonly lastLook = new Vector3();
  private hasLast = false;

  /** Jump straight to the desired pose on the next update (spawn, respawn, teleports). */
  snap(yaw?: number, pitch?: number) {
    if (yaw !== undefined) {
      this.yaw = yaw;
      snapTo(this.base, yaw);
    }
    if (pitch !== undefined) this.pitch = pitch;
    snapTo(this.yawOff, 0);
    snapTo(this.pitchOff, 0);
    this.needsSnap = true;
    this.blendT = 1;
  }

  /** Add screen-shake trauma 0..1. */
  addShake(amount: number) {
    this.trauma = Math.min(1, this.trauma + amount);
  }

  update(
    camera: Camera,
    mode: CameraMode,
    bike: BikeState,
    player: PlayerState,
    lookX: number,
    lookY: number,
    dt: number,
    world: WorldData,
    time: number,
  ) {
    const C = CAMERA_TUNING;
    const snap = this.needsSnap;
    this.needsSnap = false;
    const switched = mode !== this.mode && !snap;
    if (mode !== this.mode) {
      if (mode === "ride") {
        // keep looking where we looked; the heading spring then swings behind the bike
        snapTo(this.base, this.yaw);
        snapTo(this.yawOff, 0);
        snapTo(this.ridePitch, this.pitch);
        snapTo(this.pitchOff, 0);
      }
      this.mode = mode;
    }

    let desired: number;
    let fovT = C.fovBase;
    let distOmega: number;
    let pivotOmega: number;
    const lookActive = lookX !== 0 || lookY !== 0;
    if (mode === "ride") {
      const speed = Math.abs(bike.speed);
      // heading: nose blended toward the velocity direction (shows the drift / slide angle)
      let heading = bike.yaw;
      const hv = Math.hypot(bike.vel.x, bike.vel.z);
      if (hv > C.rideVelocityYawMinSpeed && bike.speed > 0) {
        const velYaw = Math.atan2(-bike.vel.x, -bike.vel.z);
        const wv = C.rideVelocityYawBlend * clamp((hv - C.rideVelocityYawMinSpeed) / (C.rideVelocityYawFullSpeed - C.rideVelocityYawMinSpeed), 0, 1);
        heading = bike.yaw + wrapAngle(velYaw - bike.yaw) * wv;
      }
      if (snap) snapTo(this.base, heading);
      else springAngle(this.base, heading, C.rideYawOmega, dt);

      if (lookActive) {
        this.yawOff.x = wrapAngle(this.yawOff.x - lookX);
        this.pitchOff.x += lookY;
        this.yawOff.v = this.pitchOff.v = 0;
        this.lookIdle = 0;
      } else {
        this.lookIdle += dt;
        if (this.lookIdle > C.recenterDelay && speed > C.recenterMinSpeed) {
          springTo(this.yawOff, 0, C.recenterOmega, dt);
          springTo(this.pitchOff, 0, C.recenterOmega, dt);
        } else {
          this.yawOff.v = this.pitchOff.v = 0;
        }
      }
      const basePitchT = C.ridePitch + (bike.grounded ? 0 : C.rideAirPitch);
      if (snap) snapTo(this.ridePitch, basePitchT);
      else springTo(this.ridePitch, basePitchT, C.ridePitchOmega, dt);
      this.pitchOff.x = clamp(this.pitchOff.x, C.pitchMin - this.ridePitch.x, C.pitchMax - this.ridePitch.x);
      this.yaw = wrapAngle(this.base.x + this.yawOff.x);
      this.pitch = this.ridePitch.x + this.pitchOff.x;

      this.smoothSpeed = snap ? speed : this.smoothSpeed + (speed - this.smoothSpeed) * (1 - Math.exp(-C.rideSpeedSmoothLambda * dt));
      desired =
        C.rideDistance +
        this.smoothSpeed * C.rideDistancePerSpeed +
        clamp((speed - this.smoothSpeed) * C.rideAccelPull, -0.5, C.rideAccelPullMax) +
        (bike.boosting ? C.rideBoostExtra : 0);
      fovT =
        C.fovBase +
        (C.fovMax - C.fovBase) * clamp((speed - C.fovSpeedMin) / (C.fovSpeedMax - C.fovSpeedMin), 0, 1) +
        (bike.boosting ? C.fovBoostKick : 0);
      if (bike.boosting) this.trauma = Math.max(this.trauma, C.boostShakeFloor);
      pivot.set(bike.pos.x, bike.pos.y + C.ridePivotHeight, bike.pos.z);
      distOmega = C.rideDistOmega;
      pivotOmega = C.ridePivotYOmega;
    } else {
      this.yaw = wrapAngle(this.yaw - lookX);
      this.pitch = clamp(this.pitch + lookY, C.pitchMin, C.pitchMax);
      this.smoothSpeed = 0;
      desired = C.walkDistance;
      pivot.set(player.pos.x, player.pos.y + C.walkPivotHeight, player.pos.z);
      distOmega = C.walkDistOmega;
      pivotOmega = C.walkPivotYOmega;
    }

    // vertical spring hides hover bob, step-ups and landings
    if (snap) snapTo(this.pivotY, pivot.y);
    else springTo(this.pivotY, pivot.y, pivotOmega, dt);
    pivot.y = this.pivotY.x;

    const cp = Math.cos(this.pitch);
    back.set(Math.sin(this.yaw) * cp, Math.sin(this.pitch), Math.cos(this.yaw) * cp);

    // longitudinal spring on the distance; pull in at once when the world is in the way
    if (snap) snapTo(this.dist, desired);
    else springTo(this.dist, desired, distOmega, dt);
    let dist = this.dist.x;
    const hit = raycastVoxel(world, pivot, back, dist + C.collisionPad);
    if (hit) {
      const allowed = Math.max(C.minDistance, Math.min(dist, hit.dist - C.collisionPad));
      if (allowed < dist) {
        dist = allowed;
        this.dist.x = allowed;
        this.dist.v = Math.min(0, this.dist.v);
      }
    }
    offs.copy(back).multiplyScalar(dist);

    // look target, smoothed relative to the pivot (no lag at speed, no jitter)
    if (mode === "ride") lookOffs.set(-Math.sin(this.base.x) * C.rideLookAhead, -0.2, -Math.cos(this.base.x) * C.rideLookAhead);
    else lookOffs.set(0, 0, 0);
    if (snap) {
      snapTo(this.lookX, lookOffs.x);
      snapTo(this.lookY, lookOffs.y);
      snapTo(this.lookZ, lookOffs.z);
    } else {
      springTo(this.lookX, lookOffs.x, C.lookOmega, dt);
      springTo(this.lookY, lookOffs.y, C.lookOmega, dt);
      springTo(this.lookZ, lookOffs.z, C.lookOmega, dt);
    }
    lookOffs.set(this.lookX.x, this.lookY.x, this.lookZ.x);

    // mount / dismount: blend from the previous view (kept relative to the new pivot)
    if (switched && this.hasLast) {
      this.fromOffs.copy(this.lastCam).sub(pivot);
      this.fromLook.copy(this.lastLook).sub(pivot);
      this.blendT = 0;
    }
    if (this.blendT < 1) {
      this.blendT = Math.min(1, this.blendT + dt / C.transitionTime);
      const e = smootherstep(this.blendT);
      offs.lerpVectors(this.fromOffs, offs, e);
      lookOffs.lerpVectors(this.fromLook, lookOffs, e);
    }
    camPos.copy(pivot).add(offs);
    look.copy(pivot).add(lookOffs);
    this.lastCam.copy(camPos);
    this.lastLook.copy(look);
    this.hasLast = true;

    // shake (tiny, decays)
    this.trauma = Math.max(0, this.trauma - C.shakeDecay * dt * this.trauma - 0.05 * dt);
    const a = this.trauma * this.trauma * C.shakeMax;
    if (a > 1e-4) {
      camPos.x += Math.sin(time * 37.1) * a;
      camPos.y += Math.sin(time * 53.3 + 1.3) * a;
      camPos.z += Math.sin(time * 41.7 + 2.1) * a;
    }

    camera.position.copy(camPos);
    camera.lookAt(look);

    if (snap) snapTo(this.fov, fovT);
    else springTo(this.fov, fovT, C.fovOmega, dt);
    const pc = camera as PerspectiveCamera;
    if (pc.isPerspectiveCamera && Math.abs(pc.fov - this.fov.x) > 0.01) {
      pc.fov = this.fov.x;
      pc.updateProjectionMatrix();
    }
  }
}
