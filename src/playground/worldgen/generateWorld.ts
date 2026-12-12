import type { Facing, Marker } from "../core";
import { CAREER_START_YEAR, WORLD_BOUNDS, clamp, fbm2D, hash2, lerp, seededRandom, smoothstep, valueNoise2D } from "../core";
import { BLOCK, slopeId } from "../world/blocks";
import { groundHeight } from "../world/collision";
import { WorldData } from "../world/WorldData";
import { PREFABS, rotateOffset } from "./prefabs";
import { LANE, ROAD_Y, STRAIGHT_PROFILES, BRIDGE, TUNNEL, roadSurfaceAt, sInRange } from "./roadLayout";
import type { StraightProfile } from "./roadLayout";
import { LOOP, ROAD_EDGE_OUTER, ROAD_HALF_WIDTH, getRoadPath, projectRoad, roadRight } from "./roadPath";
import type { RoadProjection } from "./roadPath";

// ─── public helpers (career module reuses these) ───────────────
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** First month/year of a date range such as "Aug 2021 - 2023" or "2023 - Present" (month defaults to 1). */
export function parseStartDate(date: string): { year: number; month: number } {
  const m = /([A-Za-z]{3,})?\.?\s*(\d{4})/.exec(date);
  if (!m) return { year: CAREER_START_YEAR, month: 1 };
  const mi = m[1] ? MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()) : -1;
  return { year: Number(m[2]), month: mi >= 0 ? mi + 1 : 1 };
}

/**
 * Loop arc length s for a date. 2018-01 .. end of the current year maps onto
 * s in [40, length - 40], so a year sign (month 1) sits at the start of its year.
 */
export function careerS(dateYear: number, month: number, currentYear = new Date().getFullYear()): number {
  const L = getRoadPath().length;
  const years = Math.max(1, currentYear - CAREER_START_YEAR + 1);
  const t = dateYear - CAREER_START_YEAR + (month - 1) / 12;
  return clamp(40 + (t * (L - 80)) / years, 40, L - 40);
}

/** @deprecated the road is a loop now: this returns the loop arc length s (same as careerS). */
export const careerZ = careerS;

// ─── constants ─────────────────────────────────────────────────
const WATER_LEVEL = 11;
/** Terrain is generated inside the loop and up to this far outside the centerline. */
const MARGIN = 56;
/** Shoulder (flattened to road height) and blend zone outer limits, as lateral distance. */
const SHOULDER = 8.5;
const BLEND = 20;
const LAMP_SPACING = 24;
const LAMP_D = 6;

const ID = {
  air: 0,
  grass: BLOCK.grass.id, dirt: BLOCK.dirt.id, stone: BLOCK.stone.id, sand: BLOCK.sand.id, cobble: BLOCK.cobble.id,
  road: BLOCK.road.id, line: BLOCK.road_line.id, edge: BLOCK.road_edge.id,
  planks: BLOCK.planks.id, log: BLOCK.log.id, water: BLOCK.water.id, lamp: BLOCK.lamp.id, fence: BLOCK.fence.id,
  leaves: BLOCK.leaves.id, red: BLOCK.wool_red.id, white: BLOCK.wool_white.id, obsidian: BLOCK.obsidian.id,
};

/** Column flags. */
const F_GEN = 1; // generated
const F_NATURAL = 2; // natural terrain (eligible for banks, trees, builds)
const F_SHOULDER = 4; // flattened shoulder beside the road
const F_SLOPE = 8; // a slope block sits on top of topY
const F_WATER = 16; // water above the top block
const F_ROAD = 32; // road / bridge / tunnel core

/** Segment 0 (west) is driven toward +z, segment 4 (east) toward -z. */
const FWD: Record<0 | 4, Facing> = { 0: "s", 4: "n" };
const BACK: Record<0 | 4, Facing> = { 0: "n", 4: "s" };

export interface GenerateStats {
  /** All lamp posts (roadside, bridge, camps, lake). */
  lampPosts: number;
  /** Roadside lamp posts on the outside of the loop. */
  roadLamps: number;
  lampBlocks: number;
  builds: number;
  trees: number;
}

/** Stats of the last generateWorld call (debug / tests). */
export const lastGenerateStats: GenerateStats = { lampPosts: 0, roadLamps: 0, lampBlocks: 0, builds: 0, trees: 0 };

export function generateWorld(
  seed: number,
  experiences: readonly { date: string }[],
  currentYear = new Date().getFullYear(),
): { world: WorldData; markers: Marker[] } {
  const world = new WorldData();
  const rng = seededRandom(seed ^ 0x9e3779b9);
  const road = getRoadPath();
  const L = road.length;
  const stats: GenerateStats = { lampPosts: 0, roadLamps: 0, lampBlocks: 0, builds: 0, trees: 0 };

  // ── column grid over the loop + margin ──
  const X0 = Math.max(WORLD_BOUNDS.minX, Math.floor(LOOP.cx - LOOP.halfX - MARGIN));
  const X1 = Math.min(WORLD_BOUNDS.maxX, Math.ceil(LOOP.cx + LOOP.halfX + MARGIN));
  const Z0 = Math.max(WORLD_BOUNDS.minZ, Math.floor(LOOP.cz - LOOP.halfZ - MARGIN));
  const Z1 = Math.min(WORLD_BOUNDS.maxZ, Math.ceil(LOOP.cz + LOOP.halfZ + MARGIN));
  const NX = X1 - X0 + 1;
  const NZ = Z1 - Z0 + 1;
  const colD = new Float32Array(NX * NZ);
  const colS = new Float32Array(NX * NZ);
  const topY = new Int16Array(NX * NZ).fill(-1);
  const flags = new Uint8Array(NX * NZ);
  const col = (x: number, z: number) =>
    x < X0 || x > X1 || z < Z0 || z > Z1 ? -1 : (z - Z0) * NX + (x - X0);

  const fill = (x: number, z: number, y0: number, y1: number, id: number) => world.fillColumn(x, z, y0, y1, id);
  /** Stone, 3 dirt, then `top` at y = t. */
  const earth = (x: number, z: number, t: number, top: number, under = ID.dirt) => {
    if (t < 1) t = 1;
    fill(x, z, 0, t - 4, ID.stone);
    fill(x, z, t - 3, t - 1, under);
    fill(x, z, t, t, top);
  };

  const lakeX = LOOP.cx, lakeZ = LOOP.cz + 80;
  const naturalHeight = (x: number, z: number) => {
    let h = 13 + 5 * fbm2D(x, z, 40, 3, seed);
    // infield lake
    const qx = (x - lakeX) / 30, qz = (z - lakeZ) / 44;
    const q = Math.sqrt(qx * qx + qz * qz);
    if (q < 1.2) h -= 9 * (1 - smoothstep(0.55, 1.05, q));
    // infield hill
    const hx = x - (LOOP.cx - 30), hz = z - (LOOP.cz - 100);
    h += 8 * Math.exp(-(hx * hx + hz * hz) / (2 * 15 * 15));
    return h;
  };

  const P: RoadProjection = { x: 0, z: 0, yaw: 0, s: 0, d: 0, seg: 0, u: 0 };

  // ── terrain + road ──
  for (let z = Z0; z <= Z1; z++) {
    for (let x = X0; x <= X1; x++) {
      projectRoad(x + 0.5, z + 0.5, P);
      const d = P.d;
      if (d > MARGIN) continue;
      const ci = (z - Z0) * NX + (x - X0);
      colD[ci] = d;
      colS[ci] = P.s;
      let fl = F_GEN;
      const ad = d < 0 ? -d : d;
      const seg = P.seg;
      const prof: StraightProfile | null = seg === 0 || seg === 4 ? STRAIGHT_PROFILES[seg] : null;
      const i = prof ? clamp(Math.round(P.u), 0, prof.n - 1) : -1;
      const level = prof ? prof.level[i] : ROAD_Y;
      const kind = prof ? prof.kind[i] : 0;
      const inBridge = prof !== null && seg === BRIDGE.seg && i >= BRIDGE.i0 && i <= BRIDGE.i1;
      const inTunnel = prof !== null && seg === TUNNEL.seg && i >= TUNNEL.i0 && i <= TUNNEL.i1;

      let hn = naturalHeight(x, z);
      let hillStone = false;
      if (prof !== null && seg === BRIDGE.seg) {
        const p = smoothstep(BRIDGE.i0 - 4, BRIDGE.i0 + 3, i) * (1 - smoothstep(BRIDGE.i1 - 3, BRIDGE.i1 + 4, i));
        if (p > 0) hn -= 10 * p * (1 - smoothstep(10, 30, ad));
      }
      if (prof !== null && seg === TUNNEL.seg) {
        const p = smoothstep(TUNNEL.i0 - 24, TUNNEL.i0, i) * (1 - smoothstep(TUNNEL.i1, TUNNEL.i1 + 24, i));
        const w = p * (1 - smoothstep(12, 36, ad));
        if (w > 0) {
          hn = lerp(hn, Math.max(hn, level + 11 + 2 * valueNoise2D(x, z, 6, seed + 7)), w);
          hillStone = w > 0.6;
        }
      }

      let t: number; // y of the top solid block
      if (inTunnel && ad <= SHOULDER) {
        // ── tunnel core: hill over the road, carved ──
        t = Math.max(Math.round(hn), level + 7);
        earth(x, z, t, ID.grass);
        fill(x, z, 0, t - 1, ID.stone);
        if (ad <= ROAD_EDGE_OUTER) {
          fill(x, z, level - 1, level - 1, ad > ROAD_HALF_WIDTH ? ID.edge : ad < 0.5 && (Math.floor(P.s) & 3) < 2 ? ID.line : ID.road);
          fill(x, z, level, level + 5, ID.air);
          if (ad < 0.5 && i % 12 === 6) fill(x, z, level + 6, level + 6, ID.lamp);
        } else if (ad <= ROAD_EDGE_OUTER + 1 && i % 6 === 3) {
          fill(x, z, level + 3, level + 3, ID.lamp);
        }
        fl |= F_ROAD;
      } else if (inBridge && ad <= SHOULDER) {
        // ── bridge: pond below, plank deck at road height ──
        t = Math.min(Math.round(hn), level - 3);
        earth(x, z, t, ID.sand, ID.sand);
        if (t < WATER_LEVEL) fill(x, z, t + 1, WATER_LEVEL, ID.water);
        if (ad <= ROAD_EDGE_OUTER + 1) {
          // deck over the asphalt + edge strip, rails one block further out
          fill(x, z, level - 1, level - 1, ID.planks);
          if (ad > ROAD_EDGE_OUTER) {
            if (i % 12 === 0 && (i / 12) % 2 === (d > 0 ? 0 : 1)) {
              fill(x, z, level, level + 1, ID.log);
              fill(x, z, level + 2, level + 2, ID.lamp);
              stats.lampPosts++;
              stats.lampBlocks++;
            } else if (i % 6 === 0) fill(x, z, level, level + 1, ID.log);
            else fill(x, z, level, level, ID.fence);
          }
          if (ad > 2.5 && ad < 3.5 && i % 8 === 4) fill(x, z, t + 1, level - 2, ID.log);
          fl |= F_ROAD;
          t = level - 1;
        } else {
          fl |= F_WATER;
        }
      } else if (ad <= ROAD_EDGE_OUTER) {
        // ── road surface ──
        t = buildRoadColumn(x, z, d, ad, level, kind, prof, i, seg as 0 | 4, P.s);
        fl |= F_ROAD;
      } else if (ad <= SHOULDER && !inBridge) {
        // ── shoulder: flat grass at road height (plain voxel steps where the road climbs) ──
        t = kind === 2 ? level - 2 : level - 1;
        earth(x, z, t, ID.grass);
        fl |= F_SHOULDER;
      } else {
        // ── natural terrain, blended toward the road near it ──
        let h = hn;
        if (ad <= BLEND && !inBridge && !inTunnel) {
          const roadTop = kind === 1 ? level : level - 1;
          h = lerp(roadTop, hn, smoothstep(SHOULDER, BLEND, ad));
        }
        t = Math.round(h);
        if (t < 1) t = 1;
        const top = hillStone && hash2(x, z, seed + 3) < 0.25 ? ID.stone : t <= WATER_LEVEL ? ID.sand : ID.grass;
        earth(x, z, t, top, hillStone ? ID.stone : ID.dirt);
        if (t < WATER_LEVEL) {
          fill(x, z, t + 1, WATER_LEVEL, ID.water);
          fl |= F_WATER;
        }
        fl |= F_NATURAL;
      }
      topY[ci] = t;
      flags[ci] = fl;
    }
  }

  function buildRoadColumn(
    x: number, z: number, d: number, ad: number, level: number, kind: number,
    prof: StraightProfile | null, i: number, seg: 0 | 4, s: number,
  ): number {
    const isEdge = ad > ROAD_HALF_WIDTH;
    const topId = isEdge ? ID.edge : ad < 0.5 && (Math.floor(s) & 3) < 2 ? ID.line : ID.road;
    const slopeKind = isEdge ? "road_edge" : "road";
    if (prof !== null) {
      const lane = prof.lane[i];
      const side = prof.laneSide[i];
      const sd = d * side; // > 0 toward the ramp half
      if (lane !== LANE.none || prof.divider[i]) {
        const R = level;
        if (lane === LANE.gap && sd > -0.5) {
          // pit (lane + its edge column)
          if (prof.laneWater[i]) {
            earth(x, z, R - 6, ID.stone, ID.stone);
            fill(x, z, R - 5, R - 2, ID.water);
            return R - 6;
          }
          earth(x, z, R - 5, ID.stone, ID.stone);
          return R - 5;
        }
        if (lane !== LANE.none && sd > -0.5 && sd < ROAD_HALF_WIDTH) {
          const top = prof.laneTop[i];
          earth(x, z, R - 1, ID.road);
          if (lane === LANE.up) {
            if (top > R) fill(x, z, R, top - 1, ID.cobble);
            world.set(x, top, z, slopeId("road", FWD[seg]));
            return top - 1;
          }
          if (lane === LANE.flat) {
            if (top - 2 >= R) fill(x, z, R, top - 2, ID.cobble);
            fill(x, z, top - 1, top - 1, ID.road);
            return top - 1;
          }
          // down
          if (top - 2 >= R) fill(x, z, R, top - 2, ID.cobble);
          world.set(x, top - 1, z, slopeId("road", BACK[seg]));
          return top - 2;
        }
        if (prof.divider[i] && sd > -1.5 && sd <= -0.5) {
          earth(x, z, R - 1, ID.edge);
          return R - 1;
        }
      }
    }
    if (kind === 0) {
      earth(x, z, level - 1, topId);
      return level - 1;
    }
    if (kind === 1) {
      earth(x, z, level - 1, topId);
      world.set(x, level, z, slopeId(slopeKind, FWD[seg]));
      return level - 1;
    }
    earth(x, z, level - 2, topId);
    world.set(x, level - 1, z, slopeId(slopeKind, BACK[seg]));
    return level - 2;
  }

  const rects: { x0: number; x1: number; z0: number; z1: number }[] = [];
  const inRects = (x: number, z: number) => rects.some((q) => x >= q.x0 && x <= q.x1 && z >= q.z0 && z <= q.z1);
  const setBlock = (x: number, y: number, z: number, id: number) => {
    world.set(x, y, z, id);
  };

  /** Clear the slope on a column so something can stand on its flat top. */
  const clearSlope = (x: number, z: number) => {
    const ci = col(x, z);
    if (ci < 0 || (flags[ci] & F_SLOPE) === 0) return;
    world.set(x, topY[ci] + 1, z, ID.air);
    flags[ci] &= ~F_SLOPE;
  };

  /** Rotation whose local -z points along (dx, dz). */
  const rotToward = (dx: number, dz: number) => {
    const opts: [number, number][] = [[0, -1], [1, 0], [0, 1], [-1, 0]];
    let best = 0, bd = -Infinity;
    for (let r = 0; r < 4; r++) {
      const v = opts[r][0] * dx + opts[r][1] * dz;
      if (v > bd) { bd = v; best = r; }
    }
    return best;
  };

  const placeLampPost = (x: number, z: number, towardX: number, towardZ: number, minD: number): boolean => {
    const ci = col(x, z);
    if (ci < 0 || (flags[ci] & F_GEN) === 0 || (flags[ci] & (F_WATER | F_ROAD)) !== 0) return false;
    if (Math.abs(colD[ci]) < minD) return false;
    const rot = rotToward(towardX, towardZ);
    const [ax, az] = rotateOffset(0, -1, rot);
    const ai = col(x + ax, z + az);
    if (ai < 0 || Math.abs(colD[ai]) <= ROAD_EDGE_OUTER + 0.3) return false;
    if (inRects(x, z)) return false;
    clearSlope(x, z);
    PREFABS.lamp_post.build(setBlock, [x, topY[ci] + 1, z], rot);
    rects.push({ x0: x - 1, x1: x + 1, z0: z - 1, z1: z + 1 });
    stats.lampPosts++;
    stats.lampBlocks++;
    return true;
  };

  // ── start / finish: checkered strip + arch ──
  const S = { x: 0, z: 0, yaw: 0, s: 0 };
  {
    for (let k = 0; k < 2; k++) {
      road.sample(k, S);
      const [rx, rz] = roadRight(S.yaw);
      for (let dl = -3; dl <= 3; dl++) {
        const x = Math.floor(S.x + rx * dl), z = Math.floor(S.z + rz * dl);
        world.set(x, ROAD_Y - 1, z, (dl + k) & 1 ? ID.obsidian : ID.white);
      }
    }
    road.sample(0, S);
    const [rx, rz] = roadRight(S.yaw);
    for (let dl = -6; dl <= 6; dl++) {
      const x = Math.floor(S.x + rx * dl), z = Math.floor(S.z + rz * dl);
      if (Math.abs(dl) === 6) {
        world.set(x, ROAD_Y - 1, z, ID.cobble);
        for (let y = ROAD_Y; y <= ROAD_Y + 7; y++) world.set(x, y, z, ID.log);
        world.set(x, ROAD_Y + 9, z, ID.lamp);
        stats.lampBlocks++;
      }
      world.set(x, ROAD_Y + 8, z, Math.abs(dl) % 2 === 0 ? ID.red : ID.white);
    }
    rects.push({ x0: Math.floor(S.x) - 8, x1: Math.floor(S.x) + 8, z0: Math.floor(S.z) - 3, z1: Math.floor(S.z) + 3 });
  }

  // ── roadside lamps on the outside of the loop ──
  for (let s0 = LAMP_SPACING / 2; s0 < L - 4; s0 += LAMP_SPACING) {
    if (sInRange(s0, L - 8, L) || s0 < 8) continue; // the gate has its own lamps
    if (sInRange(s0, TUNNEL.s0 - 3, TUNNEL.s1 + 1) || sInRange(s0, BRIDGE.s0 - 2, BRIDGE.s1 + 2)) continue;
    for (const off of [0, 1, -1, 2, -2, 3, -3]) {
      road.sample(s0 + off, S);
      const [rx, rz] = roadRight(S.yaw);
      const x = Math.floor(S.x + rx * LAMP_D), z = Math.floor(S.z + rz * LAMP_D);
      const ci = col(x, z);
      if (ci < 0 || (flags[ci] & F_SHOULDER) === 0 || (flags[ci] & F_SLOPE) !== 0) continue;
      if (placeLampPost(x, z, -rx, -rz, 5)) {
        stats.roadLamps++;
        break;
      }
    }
  }

  // ── side builds around the loop (outside and in the infield) ──
  const surfAt = (x: number, z: number) => {
    const ci = col(x, z);
    return ci < 0 ? -Infinity : topY[ci] + 1;
  };
  const tryBuild = (kind: string, ox: number, oz: number, rot: number, minRoadD: number): boolean => {
    const pre = PREFABS[kind];
    const [ax, az] = rotateOffset(pre.size[0] - 1, pre.size[2] - 1, rot);
    const bx0 = Math.min(0, ax) + ox, bx1 = Math.max(0, ax) + ox;
    const bz0 = Math.min(0, az) + oz, bz1 = Math.max(0, az) + oz;
    let base = -Infinity, low = Infinity;
    for (let x = bx0; x <= bx1; x++) {
      for (let z = bz0; z <= bz1; z++) {
        const ci = col(x, z);
        if (ci < 0) return false;
        const fl = flags[ci];
        if ((fl & F_NATURAL) === 0 || (fl & F_WATER) !== 0) return false;
        if (Math.abs(colD[ci]) < minRoadD || colD[ci] > MARGIN - 4) return false;
        const sf = topY[ci] + 1;
        if (sf <= WATER_LEVEL + 1) return false;
        if (inRects(x, z)) return false;
        if (sf > base) base = sf;
        if (sf < low) low = sf;
      }
    }
    if (base - low > 3) return false;
    for (let x = bx0; x <= bx1; x++) {
      for (let z = bz0; z <= bz1; z++) {
        clearSlope(x, z);
        const ci = col(x, z);
        const sf = topY[ci] + 1;
        if (sf < base) {
          fill(x, z, sf - 1, base - 2, ID.dirt);
          fill(x, z, base - 1, base - 1, ID.grass);
          topY[ci] = base - 1;
        }
      }
    }
    pre.build(setBlock, [ox, base, oz], rot);
    rects.push({ x0: bx0 - 3, x1: bx1 + 3, z0: bz0 - 3, z1: bz1 + 3 });
    stats.builds++;
    // a street lamp beside camps and houses, on the road-facing side
    if (kind === "camp" || kind === "house") {
      const [fx, fz] = rotateOffset(0, -1, rot);
      const cx = Math.round((bx0 + bx1) / 2), cz = Math.round((bz0 + bz1) / 2);
      const hx = Math.round(((bx1 - bx0) / 2 + 2) * fx), hz = Math.round(((bz1 - bz0) / 2 + 2) * fz);
      for (const lat of [3, -3, 5, -5]) {
        const lx = cx + hx + (fz !== 0 ? lat : 0), lz = cz + hz + (fx !== 0 ? lat : 0);
        if (placeLampPost(lx, lz, fx, fz, 9)) break;
      }
    }
    return true;
  };

  const kinds = ["camp", "house", "watchtower", "ore_outcrop", "flagpole", "house", "camp", "watchtower"];
  let buildN = 0;
  for (let s0 = 30, k = 0; s0 < L - 30; s0 += 64, k++) {
    const sj = s0 + Math.floor(rng() * 20) - 10;
    if (sInRange(sj, TUNNEL.s0 - 30, TUNNEL.s1 + 30) || sInRange(sj, BRIDGE.s0 - 20, BRIDGE.s1 + 20)) continue;
    const side = k % 2 === 0 ? 1 : -1; // + outside, - infield
    const kind = kinds[buildN % kinds.length];
    road.sample(sj, S);
    const [rx, rz] = roadRight(S.yaw);
    const rot = rotToward(-rx * side, -rz * side); // door toward the road
    let placed = false;
    for (let attempt = 0; attempt < 12 && !placed; attempt++) {
      const dist = 14 + rng() * 6 + attempt * 2;
      const ox = Math.round(S.x + rx * side * dist);
      const oz = Math.round(S.z + rz * side * dist);
      placed = tryBuild(kind, ox, oz, rot, 11);
    }
    if (placed) buildN++;
  }

  // infield lakeside camp with lamps, and a house on the hill
  {
    const camps: [string, number, number, number][] = [
      ["camp", Math.round(lakeX) - 6, Math.round(lakeZ - 44 - 16), 0],
      ["house", Math.round(lakeX) + 24, Math.round(lakeZ - 10), 3],
      ["watchtower", Math.round(lakeX) - 26, Math.round(lakeZ + 20), 1],
      ["house", Math.round(LOOP.cx - 30), Math.round(LOOP.cz - 100), 0],
      ["camp", Math.round(LOOP.cx + 30), Math.round(LOOP.cz - 150), 0],
    ];
    for (const [kind, x, z, rot] of camps) {
      for (let a = 0; a < 6; a++) {
        if (tryBuild(kind, x + (a % 2 ? a * 3 : -a * 3), z + a * 2, rot, 14)) break;
      }
    }
    // lamps around the lake shore
    for (let a = 0; a < 8; a++) {
      const ang = (a / 8) * Math.PI * 2;
      for (let r = 34; r < 46; r++) {
        const x = Math.round(lakeX + Math.cos(ang) * r * 1.0), z = Math.round(lakeZ + Math.sin(ang) * r * 1.4);
        const ci = col(x, z);
        if (ci < 0 || (flags[ci] & F_NATURAL) === 0 || (flags[ci] & F_WATER) !== 0 || topY[ci] <= WATER_LEVEL) continue;
        if (placeLampPost(x, z, lakeX - x, lakeZ - z, 12)) break;
      }
    }
  }

  // ── trees ──
  const leavesOnlyInAir = (x: number, y: number, z: number, id: number) => {
    if (id === ID.leaves && world.get(x, y, z) !== 0) return;
    world.set(x, y, z, id);
  };
  for (let gz = Z0 + 3; gz < Z1 - 3; gz += 5) {
    for (let gx = X0 + 3; gx < X1 - 3; gx += 5) {
      if (hash2(gx, gz, seed + 33) > 0.3) continue;
      const x = gx + Math.floor(hash2(gx, gz, seed + 1) * 3) - 1;
      const z = gz + Math.floor(hash2(gx, gz, seed + 2) * 3) - 1;
      const ci = col(x, z);
      if (ci < 0) continue;
      const fl = flags[ci];
      if ((fl & F_NATURAL) === 0 || (fl & (F_WATER | F_SLOPE)) !== 0) continue;
      if (Math.abs(colD[ci]) < 13 || colD[ci] > MARGIN - 3) continue;
      if (inRects(x, z)) continue;
      const t = topY[ci];
      if (t + 1 <= WATER_LEVEL + 1 || world.get(x, t, z) !== ID.grass) continue;
      PREFABS.tree.build(leavesOnlyInAir, [x, t + 1, z], 0);
      stats.trees++;
    }
  }

  // ── markers ──
  const markers: Marker[] = [];
  const at = (s: number, d: number) => {
    road.sample(s, S);
    const [rx, rz] = roadRight(S.yaw);
    return { x: S.x + rx * d, z: S.z + rz * d, yaw: S.yaw, rx, rz };
  };
  const groundAt = (x: number, z: number, fallback: number) => {
    const ci = col(Math.floor(x), Math.floor(z));
    if (ci < 0) return fallback;
    const g = groundHeight(world, x, z, topY[ci] + 1.99, 8);
    return g === -Infinity ? fallback : g;
  };
  const r3 = (v: number) => Math.round(v * 1000) / 1000;

  markers.push({
    id: "start_finish", kind: "checkpoint", pos: [r3(at(0, 0).x), ROAD_Y, r3(at(0, 0).z)],
    yaw: r3(at(0, 0).yaw), radius: 8, label: "START / FINISH",
  });
  {
    const b = at(5, 0);
    markers.push({ id: "bike_spawn", kind: "bike_spawn", pos: [r3(b.x), r3(roadSurfaceAt(5)), r3(b.z)], yaw: r3(b.yaw) });
    const p = at(5, 1.5);
    markers.push({ id: "player_spawn", kind: "player_spawn", pos: [r3(p.x), r3(roadSurfaceAt(5)), r3(p.z)], yaw: r3(p.yaw) });
  }

  /** Move roadside things out of the tunnel / bridge. */
  const clearS = (s: number) => {
    if (sInRange(s, TUNNEL.s0 - 4, TUNNEL.s1 + 4)) return TUNNEL.s0 - 8;
    if (sInRange(s, BRIDGE.s0 - 4, BRIDGE.s1 + 4)) return BRIDGE.s0 - 8;
    return s;
  };

  for (let y = CAREER_START_YEAR; y <= currentYear; y++) {
    const s = clearS(careerS(y, 1, currentYear));
    const p = at(s, 8);
    // face oncoming drivers, turned a little toward the road
    const fx = Math.sin(p.yaw) - 0.35 * p.rx, fz = Math.cos(p.yaw) - 0.35 * p.rz;
    markers.push({
      id: `year_${y}`, kind: "year_sign", pos: [r3(p.x), r3(groundAt(p.x, p.z, roadSurfaceAt(s))), r3(p.z)],
      yaw: r3(Math.atan2(-fx, -fz)), label: String(y),
    });
  }

  const order = experiences
    .map((e, i) => {
      const dt = parseStartDate(e.date);
      return { i, s: careerS(dt.year, dt.month, currentYear) };
    })
    .sort((a, b) => a.s - b.s || a.i - b.i);
  for (let n = 1; n < order.length; n++) order[n].s = Math.max(order[n].s, order[n - 1].s + 25);
  const sMax = L - 30;
  if (order.length && order[order.length - 1].s > sMax) {
    order[order.length - 1].s = sMax;
    for (let n = order.length - 2; n >= 0; n--) order[n].s = Math.min(order[n].s, order[n + 1].s - 25);
  }
  order.forEach((o, n) => {
    const side = n % 2 === 0 ? -1 : 1;
    const inTunnel = sInRange(o.s, TUNNEL.s0, TUNNEL.s1);
    const p = at(o.s, side * (inTunnel ? 3 : 6));
    markers.push({
      id: `career_${o.i}`, kind: "career_zone", pos: [r3(p.x), r3(roadSurfaceAt(o.s)), r3(p.z)],
      yaw: r3(p.yaw - side * Math.PI * 0.5), radius: 9, careerIndex: o.i,
    });
  });

  Object.assign(lastGenerateStats, stats);
  world.markAllDirty();
  return { world, markers };
}
