import type { RoadPath, RoadSample } from "../core";
import { BLOCKS, type WorldData } from "../world";
import { RAMPS, getRoadPath, sInRange } from "../worldgen";

/** Blocks that form the drivable road surface (asphalt, lines, kerbs, ramps, bridges, any slope). */
const ROAD_LIKE = new Uint8Array(256);
for (const b of BLOCKS) {
  if (b.shape === "slope" || /road|ramp|asphalt|bridge|planks/.test(b.name)) ROAD_LIKE[b.id] = 1;
}
const SOLID = new Uint8Array(256);
for (const b of BLOCKS) SOLID[b.id] = b.solid || b.shape === "slope" ? 1 : 0;

/** Sample spacing along the loop (blocks). */
const SPACING = 1;
/** Run-up kept before a ramp when respawning out of it (blocks before the first ramp slope). */
const RUN_UP = 8;

const tmp: RoadSample = { x: 0, z: 0, yaw: 0, s: 0 };

export interface RespawnPoint {
  x: number;
  /** Road surface height at (x, z). */
  y: number;
  z: number;
  yaw: number;
  s: number;
}

/**
 * The loop road's centerline (from worldgen's RoadPath) sampled every block,
 * with the drivable surface height read from the world. Samples over a ramp
 * gap (no road block in the column near the road level) are marked as gaps.
 * Used for respawning, stuck detection and lap / wrong-way tracking.
 */
export class RoadIndex {
  readonly path: RoadPath;
  readonly n: number;
  readonly spacing: number;
  /** Road surface y per sample; NaN where the road has a gap. */
  private readonly ys: Float32Array;

  constructor(world: WorldData, path: RoadPath = getRoadPath()) {
    this.path = path;
    this.n = Math.max(8, Math.round(path.length / SPACING));
    this.spacing = path.length / this.n;
    this.ys = new Float32Array(this.n).fill(NaN);
    const top = world.bounds.maxY;
    const bottom = world.bounds.minY;
    let prev = NaN;
    for (let pass = 0; pass < 2; pass++) {
      // pass 0 finds a reference height at the start line, pass 1 follows the
      // road from it (scanning from just above the previous height so a bridge
      // crossing over the road is not mistaken for it)
      for (let i = 0; i < this.n; i++) {
        const p = path.sample(i * this.spacing, tmp);
        const ix = Math.floor(p.x), iz = Math.floor(p.z);
        const from = Number.isNaN(prev) ? top : Math.min(top, Math.floor(prev) + 4);
        let y = NaN;
        for (let iy = from; iy >= bottom; iy--) {
          const id = world.get(ix, iy, iz);
          if (ROAD_LIKE[id] === 1) {
            y = iy;
            break;
          }
          // terrain (a gap floor) at or below road level before any road block;
          // solids well above the road (tunnel roofs) are skipped
          if (SOLID[id] === 1 && (Number.isNaN(prev) || iy + 1 <= prev + 1.5)) break;
        }
        if (Number.isNaN(y) && !Number.isNaN(prev)) {
          // bridge deck above the reference? retry from the top
          for (let iy = top; iy >= bottom; iy--) {
            const id = world.get(ix, iy, iz);
            if (ROAD_LIKE[id] === 1) {
              if (Math.abs(iy + 1 - prev) < 6) y = iy;
              break;
            }
            if (SOLID[id] === 1) break;
          }
        }
        if (!Number.isNaN(y)) {
          const g = groundTop(world, p.x, p.z, y);
          this.ys[i] = g;
          prev = g;
        } else {
          this.ys[i] = NaN;
        }
        if (pass === 0 && !Number.isNaN(prev)) break;
      }
    }
  }

  /** Sample index nearest to arc length s. */
  index(s: number): number {
    const i = Math.round(s / this.spacing) % this.n;
    return i < 0 ? i + this.n : i;
  }

  /** Road surface height at sample i (wrapped), NaN in a gap. */
  heightAt(i: number): number {
    return this.ys[((i % this.n) + this.n) % this.n];
  }

  /** Road surface height near arc length s: the sample's, or the closest drivable one behind it. */
  surfaceNear(s: number, range = 24): number {
    const i = this.index(s);
    for (let d = 0; d <= range; d++) {
      const a = this.heightAt(i - d);
      if (!Number.isNaN(a)) return a;
      const b = this.heightAt(i + d);
      if (!Number.isNaN(b)) return b;
    }
    return NaN;
  }

  /**
   * Where to put a vehicle lost near (x, z): the nearest road point. When that
   * point is on a jump ramp before its landing (up-slopes, lip or gap), it is
   * moved back to RUN_UP blocks before the ramp so the jump can be retried; a
   * gap found from the world alone (no ramp record) is backed out of the same
   * way. Facing the driving direction, height from the world.
   */
  respawnPoint(x: number, z: number, out: RespawnPoint): RespawnPoint {
    const near = this.path.nearest(x, z, tmp);
    let s = near.s;
    for (const r of RAMPS) {
      if (sInRange(s, r.sStart, r.sGapEnd)) {
        s = r.sStart - RUN_UP;
        break;
      }
    }
    let i = this.index(s);
    if (Number.isNaN(this.heightAt(i))) {
      let k = 0;
      while (k < this.n && Number.isNaN(this.heightAt(i))) {
        i--;
        k++;
      }
      // on the lip: walk back down the ramp, then keep a run-up on the flat
      let guard = 0;
      while (guard++ < 80 && !Number.isNaN(this.heightAt(i - 1)) && this.heightAt(i - 1) < this.heightAt(i) - 0.2) i--;
      for (let r = 0; r < RUN_UP && Math.abs(this.heightAt(i - 1) - this.heightAt(i)) < 0.05; r++) i--;
      s = i * this.spacing;
    }
    const L = this.path.length;
    s = ((s % L) + L) % L;
    const p = this.path.sample(s, tmp);
    out.x = p.x;
    out.z = p.z;
    out.yaw = p.yaw;
    out.s = p.s;
    out.y = this.heightAt(this.index(s));
    return out;
  }

  /**
   * True when a body whose bottom is at `bottomY` is stuck below the road while
   * over the road strip: in a ramp pit (water or dry) or a trench. A body
   * resting on road blocks (e.g. the skip lane beside a ramp) is never stuck.
   */
  belowRoad(world: WorldData, x: number, bottomY: number, z: number): boolean {
    const p = this.path.nearest(x, z, tmp);
    if (Math.hypot(x - p.x, z - p.z) > this.path.halfWidth + 2.5) return false;
    // what is right under the body?
    const ix = Math.floor(x), iz = Math.floor(z);
    for (let iy = Math.floor(bottomY + 0.5), stop = iy - 4; iy >= stop; iy--) {
      const id = world.get(ix, iy, iz);
      if (id === 0) continue;
      if (ROAD_LIKE[id] === 1) return false;
      break;
    }
    const gap = Number.isNaN(this.heightAt(this.index(p.s)));
    const ref = this.surfaceNear(p.s);
    return !Number.isNaN(ref) && bottomY < ref - (gap ? 1.5 : 2.5);
  }
}

/** Top surface of the road block column at (x, z) whose road block is in row `iy`. */
function groundTop(world: WorldData, x: number, z: number, iy: number): number {
  // slope-aware via the cell itself: slopes rise across the cell, cubes are flat
  const b = BLOCKS[world.get(Math.floor(x), iy, Math.floor(z))];
  if (b && b.shape === "slope") {
    const fx = x - Math.floor(x), fz = z - Math.floor(z);
    switch (b.facing) {
      case "n":
        return iy + 1 - fz;
      case "e":
        return iy + fx;
      case "s":
        return iy + fz;
      default:
        return iy + 1 - fx;
    }
  }
  return iy + 1;
}
