import { BIKE_HALF_EXTENTS, GRAVITY, clamp, damp, wrapAngle, type BikeState, type InputState } from "../core";
import type { WorldData } from "../world";
import { BLOCKS } from "../world/blocks";
import { createMoveOpts, createMoveResult, hoverGround, lastProbeSawSlope, moveBox, resetProbeSlope } from "./collide";

const DEG = Math.PI / 180;

/** Every bike tunable in one place. Speeds m/s, accelerations m/s², angles rad. */
export const BIKE_TUNING = {
  // engine
  maxSpeed: 28,
  boostMaxSpeed: 42,
  /** Launch acceleration; falls off as (1 - (v/max)^accelCurve). */
  accel: 20,
  accelCurve: 2,
  boostAccelMul: 1.8,
  reverseMaxSpeed: 8,
  reverseAccel: 10,
  brakeDecel: 24,
  /** Coasting drag: lin*v + quad*v² (compensated by the engine under throttle). */
  dragLin: 0.12,
  dragQuad: 0.004,
  /** Extra bleed when above the current max speed (after a boost). */
  overspeedDecel: 5,
  airDragMul: 0.3,
  airAccelMul: 0.25,
  handbrakeDecel: 2.5,
  /** Braking applied when nobody rides the bike. */
  parkBrakeDecel: 10,

  // steering
  steerRateLow: 1.9,
  steerRateHighDrop: 1.2,
  /** Fraction of steering available at standstill (pivot in place). */
  steerMinFactor: 0.25,
  /** Speed at which full steering is available. */
  steerFullSpeed: 4,
  steerLambda: 14,
  airSteer: 0.35,

  // off-road (grass, dirt, sand): lower top speed, softer launch, extra bleed when arriving fast
  offroadSpeedMul: 0.55,
  offroadAccelMul: 0.7,
  offroadOverspeedDecel: 14,
  /** How fast the off-road factor blends in/out (1/s), so road edges do not snap. */
  offroadBlend: 6,

  // grip and drift
  grip: 8,
  driftGrip: 2.5,
  airGrip: 0.4,
  driftYawMul: 1.6,
  driftMinSpeed: 6,
  driftLateralOn: 4,
  driftLateralOff: 2,
  /** Share of the lateral speed scrubbed by grip that is fed back forward while drifting. */
  driftSpeedKeep: 0.45,

  // boost meter (units per second)
  boostDrain: 1 / 2.5,
  boostRecharge: 1 / 6,
  driftRechargeMul: 2,
  boostMinToStart: 0.15,

  // hover
  rideHeight: 0.55,
  springK: 60,
  springC: 9,
  /** Extra damping toward the ground's vertical velocity (ramp following / launch). */
  slopeFollow: 14,
  maxHoverAccel: 400,
  /** A probe whose pod clearance exceeds this sees no ground (rideHeight + 1.2). */
  airborneClearance: 1.75,
  probeHalfWidth: 0.5,
  probeFront: 1.45,
  probeBack: 1.3,
  /** Front probes look ahead by speed * this (s), capped. */
  probeLookahead: 0.06,
  probeLookaheadMax: 1.5,
  slopeLambda: 25,
  hoverOverWater: true,

  // collision
  /**
   * Auto step-up while grounded and driving into a ledge: one block, never two.
   * A step is rejected when it would put the ground under the bike more than
   * this above the highest ground its probes ride on, so a raised hover bottom
   * cannot carry the bike over a 2-block wall. The renderer smooths the lift
   * (aux.stepLift).
   */
  stepHeight: 1.05,
  /** Step-up only when the blocked axis carries at least this share of the horizontal speed (moving toward the ledge). */
  stepMinFrac: 0.5,
  /**
   * Hover probes walk the ground out from the centre and stop at any vertical
   * face taller than this (plus a 45° slope rise): the spring never lifts the
   * bike onto a wall it is driving into; 1-block ledges are taken by the step.
   */
  probeTol: 0.35,
  /** Max lift (blocks) out of a slope the box centre sank into (bottoming out on a ramp, hard landings). */
  maxSlopeLift: 1.2,
  /**
   * Bottoming out on a slope pushes the hull up at the slope's vertical speed
   * (uphill speed for a 45° wedge), capped here: makes jump ramps launch
   * consistently instead of depending on how far the hover spring lagged.
   */
  rampContactVyMax: 13,
  /** Bounce off walls: share of the impact (normal) speed sent back away from the wall. */
  wallRestitution: 0.25,
  /** Coulomb-style scrape friction: tangential speed lost = this * impact speed. */
  wallFriction: 0.2,
  /** Impacts slower than this (m/s along the normal) are contact / scrape only. */
  wallMinImpact: 0.5,
  /** Impact speed (m/s along the normal) that maps to hit intensity 1. */
  wallHitFull: 20,
  /** forward · (-wall normal) above this counts as head-on (small turn-away kick only). */
  wallHeadOnDot: 0.8,
  /** Glancing hits swing the nose toward the wall tangent: yaw-rate kick per radian of misalignment. */
  wallAlign: 7,
  wallYawKick: 0.015,
  wallYawKickMax: 0.25,
  /** Sliding speed along a wall that maps to scrape intensity 1. */
  scrapeFull: 22,

  // jump
  /** Space is both handbrake and hop in ride mode: keep the hop small so drifts don't read as jumps. */
  hopVelocity: 4.5,
  hopCooldown: 0.35,
  landMinAirTime: 0.12,

  // visuals
  leanMax: 16 * DEG,
  driftLeanMax: 28 * DEG,
  leanFullSpeed: 12,
  rollLambda: 8,
  pitchLambdaGround: 12,
  pitchLambdaAir: 3,
  pitchAirFollow: 0.5,
  pitchAirMax: 0.45,
  steerVisualLambda: 10,
  throttleVisualLambda: 6,
};

export interface BikeEvents {
  /** Landing intensity 0..1 (0 = none) this frame. */
  landed: number;
  boostStarted: boolean;
  /** Wall impact intensity 0..1 (impact speed along the wall normal / wallHitFull). */
  wallHit: number;
  /** Sustained wall contact: sliding speed along the wall / scrapeFull, 0..1. */
  scrape: number;
  hopped: boolean;
}

/** Per-bike integration state that is not part of the shared BikeState. */
export interface BikeAux {
  ridden: boolean;
  steer: number;
  slope: number;
  groundRoll: number;
  hopTimer: number;
  prevJump: boolean;
  /** Set when the meter runs dry; boost re-arms once the button is released. */
  boostLockout: boolean;
  yawKickVel: number;
  /** Accumulated step-up height; the renderer subtracts and decays it. */
  stepLift: number;
  /** vy of the last airborne step (for landing intensity). */
  airVy: number;
  /** A probe or the box is on a slope this step (informational: HUD / effects). */
  onSlope: boolean;
  /** 0 on road, 1 fully on grass/dirt/sand (smoothed). */
  offroad: number;
  /** Accumulated since the caller last cleared them (see resetBikeEvents). */
  events: BikeEvents;
}

export const createBikeAux = (): BikeAux => ({
  ridden: false,
  offroad: 0,
  steer: 0,
  slope: 0,
  groundRoll: 0,
  hopTimer: 0,
  prevJump: false,
  boostLockout: false,
  yawKickVel: 0,
  stepLift: 0,
  airVy: 0,
  onSlope: false,
  events: { landed: 0, boostStarted: false, wallHit: 0, scrape: 0, hopped: false },
});

export function resetBikeEvents(aux: BikeAux) {
  const e = aux.events;
  e.landed = 0;
  e.boostStarted = false;
  e.wallHit = 0;
  e.scrape = 0;
  e.hopped = false;
}

/** Put the bike at rest at `pos` (AABB centre) facing `yaw`. */
export function resetBike(s: BikeState, x: number, y: number, z: number, yaw: number, aux?: BikeAux) {
  s.pos.set(x, y, z);
  s.vel.set(0, 0, 0);
  s.yaw = yaw;
  s.roll = 0;
  s.pitch = 0;
  s.speed = 0;
  s.drifting = false;
  s.boosting = false;
  s.grounded = false;
  s.airTime = 0;
  s.steerVisual = 0;
  s.throttleVisual = 0;
  if (aux) {
    aux.steer = 0;
    aux.slope = 0;
    aux.groundRoll = 0;
    aux.yawKickVel = 0;
    aux.stepLift = 0;
    aux.airVy = 0;
    aux.hopTimer = 0;
    aux.boostLockout = false;
    aux.onSlope = false;
  }
}

/** Centre y of a bike resting at its ride height above a surface at `groundY`. */
export const bikeRestY = (groundY: number) => groundY + BIKE_TUNING.rideHeight + BIKE_HALF_EXTENTS[1];

const defaultAux = createBikeAux();

/** Soft ground: grass, dirt, sand and their slopes. */
const OFFROAD_BLOCKS = new Set(
  BLOCKS.filter((b) => /^(grass|dirt|dirt_dark|sand|grass_slope_[nesw])$/.test(b.name)).map((b) => b.id),
);
const move = createMoveResult();
const moveOpts = createMoveOpts({ footX: 0, footZ: 0, hover: true });

/**
 * One fixed sub-step of the arcade hover-bike model. Mutates `s` (and `aux`).
 * Pass `aux.ridden = false` for a parked bike (input is then ignored).
 */
export function stepBike(world: WorldData, s: BikeState, input: InputState, dt: number, aux: BikeAux = defaultAux) {
  const T = BIKE_TUNING;
  const hy = BIKE_HALF_EXTENTS[1];
  const ridden = aux.ridden;
  const ev = aux.events;
  const px = s.pos.x, py = s.pos.y, pz = s.pos.z;

  // ── steering (yaw first so the velocity lags the nose: that lag is the drift) ──
  let sinY = Math.sin(s.yaw), cosY = Math.cos(s.yaw);
  let fx = -sinY, fz = -cosY;
  let vF = s.vel.x * fx + s.vel.z * fz;
  const steerIn = ridden ? clamp(input.steer, -1, 1) : 0;
  aux.steer = damp(aux.steer, steerIn, T.steerLambda, dt);
  const speedAbs = Math.abs(vF);
  const grounded0 = s.grounded;
  const driftMode = ridden && input.handbrake && grounded0 && speedAbs > T.driftMinSpeed;
  {
    const rate = T.steerRateLow - T.steerRateHighDrop * clamp(speedAbs / T.maxSpeed, 0, 1);
    const low = clamp(T.steerMinFactor + speedAbs / T.steerFullSpeed, 0, 1);
    const dir = vF < -0.5 ? -1 : 1;
    const yawRate = -aux.steer * rate * low * dir * (driftMode ? T.driftYawMul : 1) * (grounded0 ? 1 : T.airSteer);
    s.yaw = wrapAngle(s.yaw + (yawRate + aux.yawKickVel) * dt);
    aux.yawKickVel = damp(aux.yawKickVel, 0, 8, dt);
  }
  sinY = Math.sin(s.yaw);
  cosY = Math.cos(s.yaw);
  fx = -sinY;
  fz = -cosY;
  const rx = cosY, rz = -sinY;

  // ── ground probes (4 corners, each walks the surface out from the centre) ──
  const bottom = py - hy;
  vF = s.vel.x * fx + s.vel.z * fz;
  let vL = s.vel.x * rx + s.vel.z * rz;
  const la = Math.min(Math.abs(vF) * T.probeLookahead, T.probeLookaheadMax);
  const front = T.probeFront + (vF > 0 ? la : 0);
  const back = T.probeBack + (vF < 0 ? la : 0);
  const w = T.probeHalfWidth;
  const floorY = bottom - T.airborneClearance - 0.5;
  resetProbeSlope();
  let n = 0, sum = 0, nF = 0, sF = 0, nB = 0, sB = 0, nL = 0, sL = 0, nR = 0, sR = 0, gMax = -Infinity;
  for (let i = 0; i < 4; i++) {
    const lx = i & 1 ? w : -w;
    const lz = i & 2 ? front : -back;
    const g = hoverGround(world, px, pz, px + rx * lx + fx * lz, pz + rz * lx + fz * lz, bottom, T.probeTol, floorY, T.hoverOverWater);
    if (g === -Infinity || bottom - g > T.airborneClearance) continue;
    n++;
    sum += g;
    if (g > gMax) gMax = g;
    if (i & 2) { nF++; sF += g; } else { nB++; sB += g; }
    if (i & 1) { nR++; sR += g; } else { nL++; sL += g; }
  }
  aux.onSlope = lastProbeSawSlope();
  const grounded = n > 0;

  // ── surface: soft ground slows the bike (kept while airborne so a jump does not reset it) ──
  if (grounded) {
    const surf = world.get(Math.floor(px), Math.floor(sum / n - 0.01), Math.floor(pz));
    const target = OFFROAD_BLOCKS.has(surf) ? 1 : 0;
    aux.offroad += (target - aux.offroad) * Math.min(1, T.offroadBlend * dt);
  }
  const offroad = aux.offroad;

  // ── boost meter ──
  const wantBoost = ridden && input.boost;
  if (!wantBoost) aux.boostLockout = false;
  if (!s.boosting && wantBoost && !aux.boostLockout && s.boost >= T.boostMinToStart) {
    s.boosting = true;
    ev.boostStarted = true;
  }
  if (s.boosting && (!wantBoost || s.boost <= 0)) {
    if (s.boost <= 0) aux.boostLockout = true;
    s.boosting = false;
  }
  if (s.boosting) s.boost = Math.max(0, s.boost - T.boostDrain * dt);
  else s.boost = Math.min(1, s.boost + T.boostRecharge * (s.drifting ? T.driftRechargeMul : 1) * dt);

  // ── longitudinal ──
  let throttle = ridden ? clamp(input.throttle, -1, 1) : 0;
  if (s.boosting) throttle = Math.max(throttle, 1);
  const maxS = (s.boosting ? T.boostMaxSpeed : T.maxSpeed) * (1 + (T.offroadSpeedMul - 1) * offroad);
  const airMul = grounded ? 1 : T.airAccelMul;
  const dragMul = grounded ? 1 : T.airDragMul;
  const drag = (T.dragLin * Math.abs(vF) + T.dragQuad * vF * vF) * dragMul;
  if (throttle > 0) {
    if (vF < -0.5) {
      vF = Math.min(0, vF + T.brakeDecel * throttle * dt);
    } else if (vF < maxS) {
      const r = Math.max(0, vF) / maxS;
      const acc = T.accel * (s.boosting ? T.boostAccelMul : 1) * airMul * (1 + (T.offroadAccelMul - 1) * offroad);
      // drag is compensated under throttle so full throttle settles exactly at maxS
      vF = Math.min(maxS, vF + (acc * throttle * Math.max(0, 1 - Math.pow(r, T.accelCurve)) + drag * throttle) * dt);
    }
  } else if (throttle < 0) {
    if (vF > 0.5) {
      vF = Math.max(0, vF + T.brakeDecel * throttle * dt);
    } else if (grounded) {
      const r = Math.max(0, -vF) / T.reverseMaxSpeed;
      vF = Math.max(-T.reverseMaxSpeed, vF + T.reverseAccel * throttle * Math.max(0, 1 - r * r) * dt);
    }
  }
  // coasting drag (always applied, compensated above when throttling)
  if (vF !== 0) {
    const dv = Math.min(Math.abs(vF), drag * dt);
    vF -= Math.sign(vF) * dv;
  }
  if (vF > maxS) {
    const decel = T.overspeedDecel + (grounded ? T.offroadOverspeedDecel * offroad : 0);
    vF = Math.max(maxS, vF - decel * dt);
  }
  if (ridden && input.handbrake && grounded && vF > 0) vF = Math.max(0, vF - T.handbrakeDecel * dt);
  if (!ridden && grounded) {
    const k = Math.max(0, 1 - (T.parkBrakeDecel * dt) / Math.max(1e-3, Math.hypot(vF, vL)));
    vF *= k;
    vL *= k;
  }

  // ── lateral grip / drift ──
  {
    const gripK = !grounded ? T.airGrip : driftMode ? T.driftGrip : T.grip;
    const nl = vL * Math.exp(-gripK * dt);
    if (driftMode) vF += Math.sign(vF) * (Math.abs(vL) - Math.abs(nl)) * T.driftSpeedKeep;
    vL = nl;
  }
  if (driftMode && Math.abs(vL) > T.driftLateralOn) s.drifting = true;
  else if (s.drifting && (!ridden || !input.handbrake || Math.abs(vL) < T.driftLateralOff)) s.drifting = false;

  s.vel.x = fx * vF + rx * vL;
  s.vel.z = fz * vF + rz * vL;

  // ── vertical: hover spring / gravity / hop ──
  let groundVy = 0;
  if (grounded) {
    if (nF > 0 && nB > 0) {
      const raw = (sF / nF - sB / nB) / (front + back);
      aux.slope = damp(aux.slope, raw, T.slopeLambda, dt);
    }
    if (nL > 0 && nR > 0) aux.groundRoll = Math.atan2(sR / nR - sL / nL, 2 * w);
    groundVy = clamp(aux.slope * vF, -20, 24);
    const target = sum / n + T.rideHeight + hy;
    let f = T.springK * (target - py) + (T.springC + T.slopeFollow) * (groundVy - s.vel.y) - GRAVITY;
    f = clamp(f, 0, T.maxHoverAccel);
    s.vel.y += (GRAVITY + f) * dt;
  } else {
    aux.slope = damp(aux.slope, 0, 2, dt);
    aux.groundRoll = damp(aux.groundRoll, 0, 2, dt);
    s.vel.y += GRAVITY * dt;
  }
  aux.hopTimer = Math.max(0, aux.hopTimer - dt);
  const jump = ridden && input.jump;
  if (jump && !aux.prevJump && grounded && aux.hopTimer <= 0) {
    s.vel.y = Math.max(s.vel.y, groundVy) + T.hopVelocity;
    aux.hopTimer = T.hopCooldown;
    ev.hopped = true;
  }
  aux.prevJump = jump;

  // ── move + collide ──
  const vx0 = s.vel.x, vz0 = s.vel.z, vy0 = s.vel.y;
  const hs0 = Math.hypot(vx0, vz0);
  moveOpts.stepHeight = grounded ? T.stepHeight : 0;
  moveOpts.stepMinFrac = T.stepMinFrac;
  moveOpts.stepRef = gMax;
  moveOpts.maxSlopeLift = T.maxSlopeLift;
  moveBox(world, s.pos, s.vel, BIKE_HALF_EXTENTS, dt, moveOpts, move);
  aux.stepLift += move.stepped;
  if (move.onSlope) aux.onSlope = true;
  if (move.slopeLift > 0) {
    const up = s.vel.x * move.slopeDirX + s.vel.z * move.slopeDirZ;
    if (up > 0) s.vel.y = Math.max(s.vel.y, Math.min(up, T.rampContactVyMax));
  }
  if (move.hitX || move.hitZ) {
    let nx = move.hitX ? -Math.sign(vx0) : 0;
    let nz = move.hitZ ? -Math.sign(vz0) : 0;
    const nl = Math.hypot(nx, nz);
    if (nl > 0) {
      nx /= nl;
      nz /= nl;
      // n points out of the wall, toward the bike; impact = approach speed along -n
      const impact = -(vx0 * nx + vz0 * nz);
      let tx = vx0 + impact * nx;
      let tz = vz0 + impact * nz;
      const tLen = Math.hypot(tx, tz);
      if (impact > 0) {
        // keep the sliding speed minus friction, bounce part of the normal speed back
        const keepT = tLen > 1e-4 ? Math.max(0, 1 - (T.wallFriction * impact) / tLen) : 0;
        tx *= keepT;
        tz *= keepT;
        const bounce = impact > T.wallMinImpact ? impact * T.wallRestitution : 0;
        s.vel.x = tx + nx * bounce;
        s.vel.z = tz + nz * bounce;
        ev.scrape = Math.max(ev.scrape, clamp(tLen / T.scrapeFull, 0, 1));
      }
      if (impact > T.wallMinImpact) {
        const headOn = -(fx * nx + fz * nz); // 1 = nose straight into the wall
        if (headOn > T.wallHeadOnDot || tLen < 1e-3) {
          // head-on: small turn away (wall on the left -> turn right, yaw decreases)
          let side = rx * nx + rz * nz; // > 0: wall normal points to our right, i.e. wall on the left
          if (Math.abs(side) < 0.05) side = vL >= 0 ? -1 : 1;
          const kick = Math.min(T.wallYawKickMax, impact * T.wallYawKick);
          aux.yawKickVel += -Math.sign(side) * kick * 8;
        } else if (headOn > 0) {
          // glancing: swing the nose toward the wall tangent so the bike scrapes along
          const d = wrapAngle(Math.atan2(-tx, -tz) - s.yaw);
          aux.yawKickVel += clamp(d, -0.8, 0.8) * T.wallAlign;
        }
        ev.wallHit = Math.max(ev.wallHit, clamp(impact / T.wallHitFull, 0, 1));
      }
    }
  }

  // ── air time / landing ──
  const nowGrounded = grounded || move.grounded;
  if (!nowGrounded) {
    s.airTime += dt;
    aux.airVy = s.vel.y;
  } else if (s.airTime > 0) {
    if (s.airTime >= T.landMinAirTime) {
      const i = clamp(-Math.min(aux.airVy, vy0) / 18 + s.airTime * 0.15, 0.1, 1);
      ev.landed = Math.max(ev.landed, i);
    }
    s.airTime = 0;
  }
  s.grounded = nowGrounded;

  // ── outputs ──
  s.speed = s.vel.x * fx + s.vel.z * fz;
  s.steerVisual = damp(s.steerVisual, steerIn, T.steerVisualLambda, dt);
  s.throttleVisual = damp(s.throttleVisual, s.boosting ? 1 : Math.max(0, throttle), T.throttleVisualLambda, dt);
  const pitchT = nowGrounded
    ? Math.atan(aux.slope)
    : clamp(Math.atan2(s.vel.y, Math.max(Math.abs(s.speed), 4)) * T.pitchAirFollow, -T.pitchAirMax, T.pitchAirMax);
  s.pitch = damp(s.pitch, pitchT, nowGrounded ? T.pitchLambdaGround : T.pitchLambdaAir, dt);
  const leanAmt = s.drifting ? T.driftLeanMax : T.leanMax;
  const lean = -s.steerVisual * leanAmt * clamp(Math.abs(s.speed) / T.leanFullSpeed, 0, 1) * (nowGrounded ? 1 : 0.5);
  s.roll = damp(s.roll, aux.groundRoll + lean, T.rollLambda, dt);

  // ── safety: never let NaN escape ──
  if (!Number.isFinite(s.pos.x + s.pos.y + s.pos.z + s.vel.x + s.vel.y + s.vel.z + s.yaw)) {
    s.pos.set(px, py, pz);
    s.vel.set(0, 0, 0);
    if (!Number.isFinite(s.yaw)) s.yaw = 0;
    s.speed = 0;
  }
}
