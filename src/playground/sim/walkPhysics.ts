import { GRAVITY, PLAYER_HALF_EXTENTS, clamp, damp, dampAngle, wrapAngle, type InputState, type PlayerState } from "../core";
import type { WorldData } from "../world";
import { createMoveOpts, createMoveResult, isWaterAt, moveBox } from "./collide";

/** Every on-foot tunable in one place. */
export const WALK_TUNING = {
  walkSpeed: 4.3,
  sprintSpeed: 5.6,
  jumpVelocity: 9,
  /** Exponential approach rate of horizontal velocity toward the wish velocity. */
  groundAccel: 14,
  airAccel: 3,
  /** Minecraft-like: slabs/seams auto-step, a full 1-block ledge needs a jump. */
  stepHeight: 0.6,
  stepMinFrac: 0.2,
  /** Max lift onto a slope surface the feet sank into in one step. */
  maxSlopeLift: 0.65,
  /** Snap down to ground this far below (+ the slope drop for the step distance) to stick to slopes. */
  snapDown: 0.08,
  turnLambda: 12,
  /** Swimming. */
  waterGravityMul: 0.3,
  waterSpeedMul: 0.6,
  swimUpSpeed: 4,
  waterDrag: 3,
  maxFallSpeed: 50,
  /** Head follows the camera within this yaw (rad); beyond it the head returns to centre. */
  headYawRange: 1.7,
  headPitchFollow: 0.8,
  headLambda: 10,
};

export interface WalkAux {
  /** Accumulated step-up height; the renderer subtracts and decays it. */
  stepLift: number;
  inWater: boolean;
}

export const createWalkAux = (): WalkAux => ({ stepLift: 0, inWater: false });

const defaultAux = createWalkAux();
const move = createMoveResult();
const moveOpts = createMoveOpts({ footX: PLAYER_HALF_EXTENTS[0] - 1e-3, footZ: PLAYER_HALF_EXTENTS[2] - 1e-3 });

/** Place the player at rest at `pos` (AABB centre). */
export function resetPlayer(p: PlayerState, x: number, y: number, z: number, yaw: number) {
  p.pos.set(x, y, z);
  p.vel.set(0, 0, 0);
  p.yaw = yaw;
  p.headYaw = 0;
  p.headPitch = 0;
  p.grounded = false;
  p.speed = 0;
}

/** Centre y of a player standing on a surface at `groundY`. */
export const playerRestY = (groundY: number) => groundY + PLAYER_HALF_EXTENTS[1] + 0.02;

/**
 * One fixed sub-step of on-foot movement: camera-relative WASD, sprint, jump,
 * 0.6 auto step-up (1-block ledges need a jump), slope following, swimming, body yaw toward the move direction and head
 * toward the camera.
 */
export function stepWalk(
  world: WorldData,
  p: PlayerState,
  input: InputState,
  camYaw: number,
  dt: number,
  camPitch = 0,
  aux: WalkAux = defaultAux,
) {
  const T = WALK_TUNING;
  const px = p.pos.x, py = p.pos.y, pz = p.pos.z;
  const fx = -Math.sin(camYaw), fz = -Math.cos(camYaw);
  const rx = Math.cos(camYaw), rz = -Math.sin(camYaw);
  let wx = fx * input.throttle + rx * input.steer;
  let wz = fz * input.throttle + rz * input.steer;
  const wl = Math.hypot(wx, wz);
  if (wl > 1) {
    wx /= wl;
    wz /= wl;
  }
  const inWater = isWaterAt(world, px, py - PLAYER_HALF_EXTENTS[1] + 0.4, pz);
  aux.inWater = inWater;
  const speed = (input.sprint ? T.sprintSpeed : T.walkSpeed) * (inWater ? T.waterSpeedMul : 1);
  const k = 1 - Math.exp(-(p.grounded || inWater ? T.groundAccel : T.airAccel) * dt);
  p.vel.x += (wx * speed - p.vel.x) * k;
  p.vel.z += (wz * speed - p.vel.z) * k;

  if (inWater) {
    p.vel.y += GRAVITY * T.waterGravityMul * dt;
    p.vel.y *= Math.exp(-T.waterDrag * dt);
    if (input.jump) p.vel.y = Math.max(p.vel.y, T.swimUpSpeed);
  } else {
    p.vel.y = Math.max(-T.maxFallSpeed, p.vel.y + GRAVITY * dt);
    if (input.jump && p.grounded) {
      p.vel.y = T.jumpVelocity;
      p.grounded = false;
    }
  }

  // Step-up is allowed when standing on ground, or when swimming against a bank.
  const canStep = p.grounded || inWater;
  moveOpts.stepHeight = canStep ? T.stepHeight : 0;
  moveOpts.stepMinFrac = T.stepMinFrac;
  moveOpts.maxSlopeLift = T.maxSlopeLift;
  // stick to the ground when walking down slopes (a 45° slope drops 1 block per block walked)
  moveOpts.snapDown = p.grounded && !inWater && p.vel.y <= 0 ? T.snapDown + Math.hypot(p.vel.x, p.vel.z) * dt * 1.05 : 0;
  moveBox(world, p.pos, p.vel, PLAYER_HALF_EXTENTS, dt, moveOpts, move);
  aux.stepLift += move.stepped;
  p.grounded = move.grounded;
  p.speed = Math.hypot(p.vel.x, p.vel.z);

  if (wl > 0.1) p.yaw = dampAngle(p.yaw, Math.atan2(-wx, -wz), T.turnLambda, dt);
  p.yaw = wrapAngle(p.yaw);

  // head: look where the camera looks while it is roughly in front of the body
  const rel = wrapAngle(camYaw - p.yaw);
  const hy = Math.abs(rel) < T.headYawRange ? rel : 0;
  p.headYaw = damp(p.headYaw, hy, T.headLambda, dt);
  p.headPitch = damp(p.headPitch, clamp(-camPitch * T.headPitchFollow, -0.8, 0.8), T.headLambda, dt);

  if (!Number.isFinite(p.pos.x + p.pos.y + p.pos.z + p.vel.x + p.vel.y + p.vel.z)) {
    p.pos.set(px, py, pz);
    p.vel.set(0, 0, 0);
  }
}
