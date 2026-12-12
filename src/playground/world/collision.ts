import { BLOCKS, SLOPE_FACING } from "./blocks";
import type { WorldData } from "./WorldData";

export interface Vec3Like { x: number; y: number; z: number }
export interface AABB { min: Vec3Like; max: Vec3Like }

export interface SweepResult {
  /** Resolved box center. */
  pos: Vec3Like;
  /** Resolved box corners. */
  min: Vec3Like;
  max: Vec3Like;
  /** Velocity with blocked axes zeroed. */
  vel: Vec3Like;
  hitX: boolean;
  hitY: boolean;
  hitZ: boolean;
}

export interface VoxelHit {
  x: number; y: number; z: number;
  /** Outward normal of the entered face (zero vector if the ray starts inside). */
  normal: [number, number, number];
  /** 0:+x 1:-x 2:+y 3:-y 4:+z 5:-z, -1 when starting inside. */
  face: number;
  dist: number;
}

const solidT = new Uint8Array(256);
/** Raycast "solid" mode also stops at slopes (treated as full cells). */
const rayT = new Uint8Array(256);
for (const b of BLOCKS) {
  solidT[b.id] = b.solid ? 1 : 0;
  rayT[b.id] = b.solid || b.shape === "slope" ? 1 : 0;
}

/** Height 0..1 of a slope surface inside its cell; fx/fz are the fractional cell coords. */
function slopeT(code: number, fx: number, fz: number): number {
  switch (code) {
    case 1: return 1 - fz; // n: rises toward -z
    case 2: return fx; // e: rises toward +x
    case 3: return fz; // s: rises toward +z
    default: return 1 - fx; // w: rises toward -x
  }
}

/**
 * Surface y of the slope block in the cell containing (x, y, z), or null when that
 * cell is not a slope. The surface rises from the cell floor toward the slope facing.
 */
export function slopeSurfaceAt(world: WorldData, x: number, y: number, z: number): number | null {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const code = SLOPE_FACING[world.get(ix, iy, iz)];
  if (code === 0) return null;
  return iy + slopeT(code, x - ix, z - iz);
}

export function isSolidAt(world: WorldData, x: number, y: number, z: number): boolean {
  return solidT[world.get(Math.floor(x), Math.floor(y), Math.floor(z))] === 1;
}

const EPS = 1e-5;
const lo = [0, 0, 0];
const hi = [0, 0, 0];
const vv = [0, 0, 0];
const q = [0, 0, 0];

function columnBlocked(world: WorldData, a: number, ca: number, b: number, c: number): boolean {
  const b0 = Math.floor(lo[b] + EPS), b1 = Math.floor(hi[b] - EPS);
  const c0 = Math.floor(lo[c] + EPS), c1 = Math.floor(hi[c] - EPS);
  q[a] = ca;
  for (let i = b0; i <= b1; i++) {
    q[b] = i;
    for (let j = c0; j <= c1; j++) {
      q[c] = j;
      if (solidT[world.get(q[0], q[1], q[2])] === 1) return true;
    }
  }
  return false;
}

/** Exact swept move along one axis; returns true when blocked. */
function moveAxis(world: WorldData, a: number, d: number): boolean {
  if (d === 0) return false;
  const b = (a + 1) % 3, c = (a + 2) % 3;
  let shift = d;
  let hit = false;
  if (d > 0) {
    const lead = hi[a];
    const end = Math.floor(lead + d - EPS);
    for (let ca = Math.floor(lead - EPS) + 1; ca <= end; ca++) {
      if (columnBlocked(world, a, ca, b, c)) {
        shift = Math.max(0, ca - EPS - lead);
        hit = true;
        break;
      }
    }
  } else {
    const lead = lo[a];
    const end = Math.floor(lead + d + EPS);
    for (let ca = Math.floor(lead + EPS) - 1; ca >= end; ca--) {
      if (columnBlocked(world, a, ca, b, c)) {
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

/**
 * Axis separated swept AABB (order y, x, z). Slopes are not solid, so they never block.
 * Exact against the voxel grid,
 * so it cannot tunnel at any speed. `out` can be passed to avoid allocation.
 * Callers detect ground with `hitY && vel.y <= 0` (input velocity).
 */
export function sweepAABB(
  world: WorldData,
  box: AABB,
  vel: Vec3Like,
  dt: number,
  out?: SweepResult,
): SweepResult {
  lo[0] = box.min.x; lo[1] = box.min.y; lo[2] = box.min.z;
  hi[0] = box.max.x; hi[1] = box.max.y; hi[2] = box.max.z;
  vv[0] = vel.x; vv[1] = vel.y; vv[2] = vel.z;
  let hy = false, hx = false, hz = false;
  if (moveAxis(world, 1, vv[1] * dt)) { hy = true; vv[1] = 0; }
  if (moveAxis(world, 0, vv[0] * dt)) { hx = true; vv[0] = 0; }
  if (moveAxis(world, 2, vv[2] * dt)) { hz = true; vv[2] = 0; }
  const r: SweepResult = out ?? {
    pos: { x: 0, y: 0, z: 0 }, min: { x: 0, y: 0, z: 0 }, max: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 }, hitX: false, hitY: false, hitZ: false,
  };
  r.min.x = lo[0]; r.min.y = lo[1]; r.min.z = lo[2];
  r.max.x = hi[0]; r.max.y = hi[1]; r.max.z = hi[2];
  r.pos.x = (lo[0] + hi[0]) * 0.5; r.pos.y = (lo[1] + hi[1]) * 0.5; r.pos.z = (lo[2] + hi[2]) * 0.5;
  r.vel.x = vv[0]; r.vel.y = vv[1]; r.vel.z = vv[2];
  r.hitX = hx; r.hitY = hy; r.hitZ = hz;
  return r;
}

/**
 * DDA voxel raycast. `mode` "solid" (default) hits solid blocks and slopes (as full
 * cells), "any" hits any
 * non-air block (editor). `dir` need not be normalized.
 */
export function raycastVoxel(
  world: WorldData,
  origin: Vec3Like,
  dir: Vec3Like,
  maxDist: number,
  mode: "solid" | "any" = "solid",
): VoxelHit | null {
  const len = Math.hypot(dir.x, dir.y, dir.z);
  if (len === 0) return null;
  const dx = dir.x / len, dy = dir.y / len, dz = dir.z / len;
  let x = Math.floor(origin.x), y = Math.floor(origin.y), z = Math.floor(origin.z);
  const hitTest = (id: number) => (mode === "solid" ? rayT[id] === 1 : id !== 0);
  if (hitTest(world.get(x, y, z))) return { x, y, z, normal: [0, 0, 0], face: -1, dist: 0 };
  const stepX = dx > 0 ? 1 : -1, stepY = dy > 0 ? 1 : -1, stepZ = dz > 0 ? 1 : -1;
  const tdx = dx !== 0 ? Math.abs(1 / dx) : Infinity;
  const tdy = dy !== 0 ? Math.abs(1 / dy) : Infinity;
  const tdz = dz !== 0 ? Math.abs(1 / dz) : Infinity;
  let tx = dx > 0 ? (x + 1 - origin.x) * tdx : dx < 0 ? (origin.x - x) * tdx : Infinity;
  let ty = dy > 0 ? (y + 1 - origin.y) * tdy : dy < 0 ? (origin.y - y) * tdy : Infinity;
  let tz = dz > 0 ? (z + 1 - origin.z) * tdz : dz < 0 ? (origin.z - z) * tdz : Infinity;
  const maxSteps = Math.ceil(maxDist * 3) + 4;
  for (let i = 0; i < maxSteps; i++) {
    let t: number;
    let face: number;
    if (tx <= ty && tx <= tz) { t = tx; x += stepX; tx += tdx; face = stepX > 0 ? 1 : 0; }
    else if (ty <= tz) { t = ty; y += stepY; ty += tdy; face = stepY > 0 ? 3 : 2; }
    else { t = tz; z += stepZ; tz += tdz; face = stepZ > 0 ? 5 : 4; }
    if (t > maxDist) return null;
    if (hitTest(world.get(x, y, z))) {
      const normal: [number, number, number] = [0, 0, 0];
      if (face < 2) normal[0] = face === 0 ? 1 : -1;
      else if (face < 4) normal[1] = face === 2 ? 1 : -1;
      else normal[2] = face === 4 ? 1 : -1;
      return { x, y, z, normal, face, dist: t };
    }
  }
  return null;
}

/**
 * y of the ground surface under (x, z): scanning down from the cell containing `fromY`
 * (at most `maxDrop` blocks), the first solid block gives its top (y + 1) and the first
 * slope block gives its fractional surface (cell y + 0..1 at this x/z, which may lie a
 * little above `fromY` when the probe starts inside the wedge). -Infinity when nothing.
 */
export function groundHeight(world: WorldData, x: number, z: number, fromY: number, maxDrop = 64): number {
  const ix = Math.floor(x), iz = Math.floor(z);
  const b = world.bounds;
  if (ix < b.minX || ix > b.maxX || iz < b.minZ || iz > b.maxZ) return -Infinity;
  const start = Math.floor(fromY);
  const stop = Math.max(Math.floor(fromY - maxDrop), world.bounds.minY - 1);
  for (let y = start; y >= stop; y--) {
    const id = world.get(ix, y, iz);
    if (solidT[id] === 1) return y + 1;
    const code = SLOPE_FACING[id];
    if (code !== 0) return y + slopeT(code, x - ix, z - iz);
  }
  return -Infinity;
}
