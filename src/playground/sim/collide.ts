import type { Vector3 } from "three";
import type { Facing } from "../core";
import { BLOCK, BLOCKS, type WorldData } from "../world";

/** Result of `moveBox`; reuse one per body to avoid allocation. */
export interface MoveResult {
  hitX: boolean;
  hitY: boolean;
  hitZ: boolean;
  /** Standing on something after this step (landed on a cube, lifted onto / snapped down to a slope). */
  grounded: boolean;
  /** Height gained by an automatic step-up this step (0 when none). */
  stepped: number;
  /** Height the box was lifted to sit on a slope surface this step (0 when none). */
  slopeLift: number;
  /** The box is resting on a slope surface. */
  onSlope: boolean;
  /** Uphill direction (unit, horizontal) of the slope the box was lifted onto this step; 0,0 when none. */
  slopeDirX: number;
  slopeDirZ: number;
}

export const createMoveResult = (): MoveResult => ({
  hitX: false,
  hitY: false,
  hitZ: false,
  grounded: false,
  stepped: 0,
  slopeLift: 0,
  onSlope: false,
  slopeDirX: 0,
  slopeDirZ: 0,
});

/**
 * Per-body move options (mutate one object per body, no allocation per step).
 *
 * `hover`: how a hovering body (the bike) treats "ramp ground", a solid cell
 * whose top continues a slope surface (the fill directly under a slope, or the
 * cell a slope's high edge runs into). The hover box's flat bottom would
 * otherwise snag on those stair corners while its spring rides the slope. For a
 * hover body, ramp ground lets the box through its faces across the slope
 * (the up/down-hill faces), and through its side faces only when the box is
 * already inside the ramp (the cell it comes from is ramp ground or a slope).
 * So the side of a ramp is a wall like any other; plain walls always block.
 */
export interface MoveOpts {
  stepHeight: number;
  /** Step-up only when the blocked axis carries at least this share of the horizontal speed. */
  stepMinFrac: number;
  /**
   * When finite, a step-up is rejected if the highest ground under the stepped
   * footprint is above `stepRef + stepHeight` (stops a hovering box from
   * "stepping" onto a wall top relative to its raised bottom).
   */
  stepRef: number;
  /** Footprint half extents (x, z) sampled for slope lift / snap. 0 = centre only. */
  footX: number;
  footZ: number;
  /** Max height a box is lifted to reach a slope surface it overlaps. */
  maxSlopeLift: number;
  /** Snap down onto ground at most this far below (0 = off). Use while walking on the ground. */
  snapDown: number;
  hover: boolean;
}

export const createMoveOpts = (o: Partial<MoveOpts> = {}): MoveOpts => ({
  stepHeight: 0,
  stepMinFrac: 0.5,
  stepRef: NaN,
  footX: 0,
  footZ: 0,
  maxSlopeLift: 0.6,
  snapDown: 0,
  hover: false,
  ...o,
});

type Half = readonly [number, number, number];

// ─── block tables ──────────────────────────────────────────────
const SOLID = new Uint8Array(256);
/** 0 = not a slope, else 1..4 = facing n, e, s, w. */
const SLOPE = new Uint8Array(256);
const FACING_CODE: Record<Facing, number> = { n: 1, e: 2, s: 3, w: 4 };
/** Horizontal unit vector of each facing code ("n" = -z). */
const FDX = [0, 0, 1, 0, -1];
const FDZ = [0, -1, 0, 1, 0];
for (const b of BLOCKS) {
  if (b.shape === "slope") {
    SLOPE[b.id] = FACING_CODE[b.facing ?? "n"];
    SOLID[b.id] = 0;
  } else {
    SOLID[b.id] = b.solid ? 1 : 0;
  }
}
export const WATER_ID = BLOCK.water.id;

/** Surface height of slope code `f` in cell row `iy` at world (x, z). */
function slopeTop(f: number, x: number, iy: number, z: number): number {
  const fx = x - Math.floor(x);
  const fz = z - Math.floor(z);
  switch (f) {
    case 1:
      return iy + 1 - fz; // rises toward -z
    case 2:
      return iy + fx; // rises toward +x
    case 3:
      return iy + fz; // rises toward +z
    default:
      return iy + 1 - fx; // rises toward -x
  }
}

/** Ramp bodies are at most this many solid cells deep under their slope surface. */
const RAMP_DEPTH = 3;

/**
 * Facing code of the slope a solid cell belongs to (0 = none): the slope that
 * tops its solid stack (within RAMP_DEPTH cells above), or a slope / ramp
 * stack on its low side whose high edge runs into it (the lip / plateau cell
 * at the top of a ramp).
 */
function rampFacing(world: WorldData, ix: number, iy: number, iz: number): number {
  for (let k = 1; k <= RAMP_DEPTH; k++) {
    const id = world.get(ix, iy + k, iz);
    if (SLOPE[id]) return SLOPE[id];
    if (SOLID[id] !== 1) break;
  }
  for (let f = 1; f <= 4; f++) {
    const nx = ix - FDX[f], nz = iz - FDZ[f];
    for (let k = 0; k <= RAMP_DEPTH; k++) {
      const id = world.get(nx, iy + k, nz);
      if (SLOPE[id] === f) return f;
      if (SOLID[id] !== 1) break;
    }
  }
  return 0;
}

// ─── swept AABB (own copy of the world's sweep, with ramp-ground rules) ──
const EPS = 1e-5;
const lo = [0, 0, 0];
const hi = [0, 0, 0];
const vv = [0, 0, 0];
const q = [0, 0, 0];
let W: WorldData | null = null;
let hoverMode = false;
/** Sign of the motion on the axis being swept. */
let moveSign = 0;

function cellBlocks(a: number): boolean {
  const w = W as WorldData;
  if (SOLID[w.get(q[0], q[1], q[2])] !== 1) return false;
  if (a === 1 || !hoverMode) return true;
  const f = rampFacing(w, q[0], q[1], q[2]);
  if (f === 0) return true;
  // entering across the slope (through its low / high face)
  if ((FDX[f] !== 0) === (a === 0)) return false;
  // entering through a side face: only from inside the ramp body
  const px = a === 0 ? q[0] - moveSign : q[0];
  const pz = a === 2 ? q[2] - moveSign : q[2];
  const id = w.get(px, q[1], pz);
  if (SLOPE[id] !== 0) return false;
  return !(SOLID[id] === 1 && rampFacing(w, px, q[1], pz) !== 0);
}

function columnBlocked(a: number, ca: number, b: number, c: number): boolean {
  const b0 = Math.floor(lo[b] + EPS), b1 = Math.floor(hi[b] - EPS);
  const c0 = Math.floor(lo[c] + EPS), c1 = Math.floor(hi[c] - EPS);
  q[a] = ca;
  for (let i = b0; i <= b1; i++) {
    q[b] = i;
    for (let j = c0; j <= c1; j++) {
      q[c] = j;
      if (cellBlocks(a)) return true;
    }
  }
  return false;
}

function moveAxis(a: number, d: number): boolean {
  if (d === 0) return false;
  moveSign = d > 0 ? 1 : -1;
  const b = (a + 1) % 3, c = (a + 2) % 3;
  let shift = d;
  let hit = false;
  if (d > 0) {
    const lead = hi[a];
    const end = Math.floor(lead + d - EPS);
    for (let ca = Math.floor(lead - EPS) + 1; ca <= end; ca++) {
      if (columnBlocked(a, ca, b, c)) {
        shift = Math.max(0, ca - EPS - lead);
        hit = true;
        break;
      }
    }
  } else {
    const lead = lo[a];
    const end = Math.floor(lead + d + EPS);
    for (let ca = Math.floor(lead + EPS) - 1; ca >= end; ca--) {
      if (columnBlocked(a, ca, b, c)) {
        shift = Math.min(0, ca + 1 + EPS - lead);
        hit = true;
        break;
      }
    }
  }
  lo[a] += shift;
  hi[a] += shift;
  return hit;
}

interface Sweep {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  hitX: boolean;
  hitY: boolean;
  hitZ: boolean;
}
const mkSweep = (): Sweep => ({ x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, hitX: false, hitY: false, hitZ: false });
const rA = mkSweep();
const rB = mkSweep();
const rC = mkSweep();
const rD = mkSweep();

/** Axis-separated sweep (y, x, z) of a box centred at (x, y, z) by v * dt. */
function sweep(x: number, y: number, z: number, h: Half, vx: number, vy: number, vz: number, dt: number, r: Sweep) {
  lo[0] = x - h[0];
  lo[1] = y - h[1];
  lo[2] = z - h[2];
  hi[0] = x + h[0];
  hi[1] = y + h[1];
  hi[2] = z + h[2];
  vv[0] = vx;
  vv[1] = vy;
  vv[2] = vz;
  r.hitX = r.hitY = r.hitZ = false;
  if (moveAxis(1, vv[1] * dt)) {
    r.hitY = true;
    vv[1] = 0;
  }
  if (moveAxis(0, vv[0] * dt)) {
    r.hitX = true;
    vv[0] = 0;
  }
  if (moveAxis(2, vv[2] * dt)) {
    r.hitZ = true;
    vv[2] = 0;
  }
  r.x = (lo[0] + hi[0]) * 0.5;
  r.y = (lo[1] + hi[1]) * 0.5;
  r.z = (lo[2] + hi[2]) * 0.5;
  r.vx = vv[0];
  r.vy = vv[1];
  r.vz = vv[2];
}

// ─── slope lift / snap helpers ─────────────────────────────────
let footSlope = false;
/** Facing code of the slope found by the last slopeAbove / footSlopeLift. */
let liftFacing = 0;

/** Highest slope surface in (bottom, bottom + maxLift] at column (x, z); -Infinity if none. */
function slopeAbove(world: WorldData, x: number, z: number, bottom: number, maxLift: number): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  const top = Math.floor(bottom + maxLift);
  for (let iy = Math.floor(bottom); iy <= top; iy++) {
    const id = world.get(ix, iy, iz);
    const f = SLOPE[id];
    if (f) {
      const s = slopeTop(f, x, iy, z);
      if (s > bottom + 1e-6 && s <= bottom + maxLift) {
        liftFacing = f;
        return s;
      }
    } else if (SOLID[id] === 1 && iy > Math.floor(bottom)) {
      return -Infinity;
    }
  }
  return -Infinity;
}

/** Highest ground (cube top or slope surface) in [bottom - drop, bottom + eps] at (x, z); -Infinity if none. */
function groundNear(world: WorldData, x: number, z: number, bottom: number, drop: number): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  const stop = Math.floor(bottom - drop);
  for (let iy = Math.floor(bottom + 1e-4); iy >= stop; iy--) {
    const id = world.get(ix, iy, iz);
    const f = SLOPE[id];
    if (f) {
      const s = slopeTop(f, x, iy, z);
      if (s <= bottom + 1e-4) {
        footSlope = true;
        return s >= bottom - drop ? s : -Infinity;
      }
      continue;
    }
    if (SOLID[id] === 1) {
      const t = iy + 1;
      if (t <= bottom + 1e-4) return t >= bottom - drop ? t : -Infinity;
    }
  }
  return -Infinity;
}

const FOOT_SX = [0, -1, 1, -1, 1];
const FOOT_SZ = [0, -1, -1, 1, 1];

/** Max over the footprint sample points of `slopeAbove`. */
function footSlopeLift(world: WorldData, x: number, z: number, bottom: number, fx: number, fz: number, maxLift: number) {
  let best = -Infinity;
  let facing = 0;
  const n = fx > 0 || fz > 0 ? 5 : 1;
  for (let i = 0; i < n; i++) {
    liftFacing = 0;
    const s = slopeAbove(world, x + FOOT_SX[i] * fx, z + FOOT_SZ[i] * fz, bottom, maxLift);
    if (s > best) {
      best = s;
      facing = liftFacing;
    }
  }
  liftFacing = facing;
  return best;
}

/** Max over the footprint sample points of `groundNear`. Sets footSlope when the winner is a slope. */
function footGround(world: WorldData, x: number, z: number, bottom: number, fx: number, fz: number, drop: number) {
  let best = -Infinity;
  let slope = false;
  const n = fx > 0 || fz > 0 ? 5 : 1;
  for (let i = 0; i < n; i++) {
    footSlope = false;
    const g = groundNear(world, x + FOOT_SX[i] * fx, z + FOOT_SZ[i] * fz, bottom, drop);
    if (g > best) {
      best = g;
      slope = footSlope;
    }
  }
  footSlope = slope;
  return best;
}

/**
 * Sweeps a box (centre `pos`, half extents `half`) by `vel * dt` against the
 * voxel world, mutating `pos` and `vel` in place.
 *
 * - Blocked horizontally with `o.stepHeight > 0`: retries the move lifted by up
 *   to stepHeight (seams, Minecraft-style 0.6 step for walkers) and keeps
 *   whichever result travelled further. Only for an axis carrying at least
 *   `o.stepMinFrac` of the horizontal speed.
 * - Slopes are not solid: a box that ends the step overlapping a slope cell is
 *   lifted up to the slope surface (sampled over the `o.footX/footZ`
 *   footprint), which counts as ground.
 * - `o.snapDown`: snaps a walker down onto ground just below (walking down slopes).
 */
export function moveBox(
  world: WorldData,
  pos: Vector3,
  vel: Vector3,
  half: Half,
  dt: number,
  o: MoveOpts,
  out: MoveResult,
): MoveResult {
  W = world;
  hoverMode = o.hover;
  const vy0 = vel.y;
  sweep(pos.x, pos.y, pos.z, half, vel.x, vel.y, vel.z, dt, rA);
  let res = rA;
  let hitX = rA.hitX;
  let hitZ = rA.hitZ;
  let hitY = rA.hitY;
  let grounded = rA.hitY && vy0 <= 0;
  let stepped = 0;
  let vx = rA.vx;
  let vz = rA.vz;
  let vy = rA.vy;

  if (o.stepHeight > 0 && (rA.hitX || rA.hitZ)) {
    const hs = Math.hypot(vel.x, vel.z);
    const okX = rA.hitX && Math.abs(vel.x) >= o.stepMinFrac * hs;
    const okZ = rA.hitZ && Math.abs(vel.z) >= o.stepMinFrac * hs;
    if (hs > 1e-4 && (okX || okZ)) {
      sweep(pos.x, pos.y, pos.z, half, 0, o.stepHeight, 0, 1, rB);
      const lift = rB.y - pos.y;
      if (lift > 1e-3) {
        sweep(rB.x, rB.y, rB.z, half, vel.x, 0, vel.z, dt, rC);
        sweep(rC.x, rC.y, rC.z, half, 0, -lift + Math.min(0, vy0 * dt), 0, 1, rD);
        const ax = rA.x - pos.x;
        const az = rA.z - pos.z;
        const dx = rD.x - pos.x;
        const dz = rD.z - pos.z;
        let ok = dx * dx + dz * dz > ax * ax + az * az + 1e-6;
        if (ok && Number.isFinite(o.stepRef)) {
          const g = footGround(world, rD.x, rD.z, rD.y - half[1], half[0] - 1e-3, half[2] - 1e-3, o.stepHeight + 4);
          if (g > o.stepRef + o.stepHeight + 1e-3) ok = false;
        }
        if (ok) {
          res = rD;
          hitX = rC.hitX;
          hitZ = rC.hitZ;
          hitY = rD.hitY;
          grounded = rD.hitY || grounded;
          stepped = Math.max(0, rD.y - pos.y);
          vx = rC.vx;
          vz = rC.vz;
          vy = rD.hitY && vy0 < 0 ? 0 : vy0;
        }
      }
    }
  }

  pos.set(res.x, res.y, res.z);
  vel.set(vx, vy, vz);

  // ── slopes: lift out of a slope we overlap, or snap down onto one just below ──
  let slopeLift = 0;
  let onSlope = false;
  let sdx = 0, sdz = 0;
  const bottom = pos.y - half[1];
  const top = footSlopeLift(world, pos.x, pos.z, bottom, o.footX, o.footZ, o.maxSlopeLift);
  if (top > bottom) {
    sweep(pos.x, pos.y, pos.z, half, 0, top - bottom, 0, 1, rB);
    slopeLift = rB.y - pos.y;
    pos.y = rB.y;
    sdx = FDX[liftFacing];
    sdz = FDZ[liftFacing];
    if (vel.y < 0) vel.y = 0;
    grounded = true;
    onSlope = true;
  } else if (o.snapDown > 0 && !grounded && vy0 <= 0) {
    const g = footGround(world, pos.x, pos.z, bottom, o.footX, o.footZ, o.snapDown);
    if (g > -Infinity) {
      const isSlope = footSlope;
      if (bottom - g > 1e-6) {
        sweep(pos.x, pos.y, pos.z, half, 0, g - bottom, 0, 1, rB);
        pos.y = rB.y;
      }
      if (vel.y < 0) vel.y = 0;
      grounded = true;
      onSlope = isSlope;
    }
  } else if (grounded) {
    footGround(world, pos.x, pos.z, bottom, o.footX, o.footZ, 0.05);
    onSlope = footSlope;
  }

  W = null;
  out.hitX = hitX;
  out.hitY = hitY;
  out.hitZ = hitZ;
  out.grounded = grounded;
  out.stepped = stepped;
  out.slopeLift = slopeLift;
  out.onSlope = onSlope;
  out.slopeDirX = sdx;
  out.slopeDirZ = sdz;
  return out;
}

// ─── hover ground probes ───────────────────────────────────────
let probeSawSlope = false;
/** True when the last `hoverGround` call met a slope surface anywhere along its march. */
export const lastProbeSawSlope = () => probeSawSlope;

/**
 * Ground under (x, z) scanning down from `fromY` to `floorY`. NaN when the
 * cell containing `fromY` is solid (the scan starts inside a wall).
 */
function scanDown(world: WorldData, x: number, z: number, fromY: number, floorY: number, water: boolean): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  const b = world.bounds;
  if (ix < b.minX || ix > b.maxX || iz < b.minZ || iz > b.maxZ) return -Infinity;
  const start = Math.floor(fromY);
  const stop = Math.max(Math.floor(floorY), b.minY - 1);
  for (let y = start; y >= stop; y--) {
    const id = world.get(ix, y, iz);
    const f = SLOPE[id];
    if (f) {
      probeSawSlope = true;
      return slopeTop(f, x, y, z);
    }
    if (SOLID[id] === 1) return y === start ? NaN : y + 1;
    if (water && id === WATER_ID) return y + 1;
  }
  return -Infinity;
}

const PROBE_STEP = 0.3;

/**
 * Ground seen by a hover probe at (x1, z1), found by walking the surface from
 * the body centre (x0, z0) in ~0.3 block steps. Each step may rise at most
 * one block per block travelled (a 45° slope) plus `tol`, or reach anything
 * below `bottom + tol`. A vertical face taller than that stops the walk and the
 * probe reports the ground at the foot of the face, so the hover spring never
 * lifts the body onto a wall it is driving into. -Infinity = no ground within
 * reach (above `floorY`).
 */
export function hoverGround(
  world: WorldData,
  x0: number,
  z0: number,
  x1: number,
  z1: number,
  bottom: number,
  tol: number,
  floorY: number,
  water: boolean,
): number {
  let cur = scanDown(world, x0, z0, bottom + tol, floorY, water);
  if (Number.isNaN(cur)) cur = surfaceBelow(world, x0, z0, bottom + tol, bottom + tol - floorY, water);
  const dx = x1 - x0, dz = z1 - z0;
  const dist = Math.hypot(dx, dz);
  const n = Math.max(1, Math.ceil(dist / PROBE_STEP));
  const seg = dist / n;
  for (let k = 1; k <= n; k++) {
    const t = k / n;
    const from = cur > -Infinity ? Math.max(cur + seg + tol, bottom + tol) : bottom + tol;
    const g = scanDown(world, x0 + dx * t, z0 + dz * t, from, floorY, water);
    if (Number.isNaN(g)) break;
    cur = g;
  }
  return cur;
}

/** Resets the slope flag read by `lastProbeSawSlope`. */
export function resetProbeSlope() {
  probeSawSlope = false;
}

// ─── block lookups ─────────────────────────────────────────────
/** True when a box (centre + half extents) overlaps no solid block (slopes are not solid). */
export function boxFree(world: WorldData, x: number, y: number, z: number, half: Half): boolean {
  const e = 1e-4;
  const x0 = Math.floor(x - half[0] + e), x1 = Math.floor(x + half[0] - e);
  const y0 = Math.floor(y - half[1] + e), y1 = Math.floor(y + half[1] - e);
  const z0 = Math.floor(z - half[2] + e), z1 = Math.floor(z + half[2] - e);
  for (let iy = y0; iy <= y1; iy++)
    for (let iz = z0; iz <= z1; iz++)
      for (let ix = x0; ix <= x1; ix++) if (SOLID[world.get(ix, iy, iz)] === 1) return false;
  return true;
}

/**
 * True when a hover body's box overlaps no solid block other than ramp ground
 * (the stair cells under / at the end of a slope its spring rides over).
 */
export function boxFreeHover(world: WorldData, x: number, y: number, z: number, half: Half): boolean {
  const e = 1e-4;
  const x0 = Math.floor(x - half[0] + e), x1 = Math.floor(x + half[0] - e);
  const y0 = Math.floor(y - half[1] + e), y1 = Math.floor(y + half[1] - e);
  const z0 = Math.floor(z - half[2] + e), z1 = Math.floor(z + half[2] - e);
  for (let iy = y0; iy <= y1; iy++)
    for (let iz = z0; iz <= z1; iz++)
      for (let ix = x0; ix <= x1; ix++)
        if (SOLID[world.get(ix, iy, iz)] === 1 && rampFacing(world, ix, iy, iz) === 0) return false;
  return true;
}

/**
 * Top of the first solid block or slope surface (or water surface when
 * `water`) at or below `fromY`, scanning at most `maxDrop` blocks. -Infinity
 * when nothing is found or the column is out of the world's x/z bounds.
 */
export function surfaceBelow(world: WorldData, x: number, z: number, fromY: number, maxDrop: number, water: boolean): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  const b = world.bounds;
  if (ix < b.minX || ix > b.maxX || iz < b.minZ || iz > b.maxZ) return -Infinity;
  const start = Math.floor(fromY);
  const stop = Math.max(Math.floor(fromY - maxDrop), b.minY - 1);
  for (let y = start; y >= stop; y--) {
    const id = world.get(ix, y, iz);
    const f = SLOPE[id];
    if (f) return slopeTop(f, x, y, z);
    if (SOLID[id] === 1 || (water && id === WATER_ID)) return y + 1;
  }
  return -Infinity;
}

export const isWaterAt = (world: WorldData, x: number, y: number, z: number) =>
  world.get(Math.floor(x), Math.floor(y), Math.floor(z)) === WATER_ID;

