import { SEGMENTS, rawToS, sToRaw } from "./roadPath";

/**
 * Height profile and set pieces of the loop road, fixed by code (seed independent).
 *
 * Only the two long straights (segments 0 = west, 4 = east, both parallel to z) change
 * height: corners and the short straights stay flat at ROAD_Y. A straight is a row of
 * cells i = 0..n-1 (i = distance along the segment, cell centres on whole numbers).
 * Height changes are single slope cells (1 block over 1 cell) with at least 3 flat
 * cells between them, so the average grade is at most 1 in 4.
 */

/** Surface height (feet level) of the flat road. Road blocks sit at y = ROAD_Y - 1. */
export const ROAD_Y = 14;

export type StraightSeg = 0 | 4;

export interface RampDef {
  seg: StraightSeg;
  /** Cell index of the first ramp slope. */
  i0: number;
  /** Gap length in cells (6..9). */
  gap: number;
  /** Which half of the road carries the ramp: +1 = outside (driver's right), -1 = inside. */
  side: 1 | -1;
  /** Gap floods with water instead of being an open pit. */
  water: boolean;
}

export interface RampInfo extends RampDef {
  /** Loop s of the first ramp slope, the lip, the gap and the end of the landing. */
  sStart: number;
  sLip: number;
  sGapStart: number;
  sGapEnd: number;
  sEnd: number;
  /** Road surface height the ramp sits on. */
  baseY: number;
}

export interface SpanInfo { seg: StraightSeg; i0: number; i1: number; s0: number; s1: number }

interface HillDef { seg: StraightSeg; i0: number; levels: number; plateau: number }

/** Index of the start line on the west straight (= LOOP.startOffset). */
export const START_I = 60;
/** Ramp cells: 3 up-slopes, a lip, the gap, then a 7-cell landing back down to the road. */
export const RAMP_UP = 3;
export const RAMP_LANDING = 7;
/** Flat road kept before a ramp and after its landing. */
const RAMP_APPROACH = 8;
const RAMP_RUNOUT = 4;
const HILL_SPACING = 4;

const HILLS: HillDef[] = [
  { seg: 0, i0: 110, levels: 2, plateau: 14 },
  { seg: 0, i0: 335, levels: 1, plateau: 10 },
  { seg: 4, i0: 150, levels: 3, plateau: 16 },
];

const RAMP_DEFS: RampDef[] = [
  { seg: 0, i0: 170, gap: 7, side: 1, water: false },
  { seg: 0, i0: 290, gap: 8, side: -1, water: true },
  { seg: 4, i0: 30, gap: 6, side: 1, water: false },
  { seg: 4, i0: 205, gap: 9, side: -1, water: true },
  { seg: 4, i0: 260, gap: 7, side: 1, water: false },
  { seg: 4, i0: 320, gap: 8, side: -1, water: true },
];

const BRIDGE_DEF = { seg: 0 as StraightSeg, i0: 215, i1: 260 };
const TUNNEL_DEF = { seg: 4 as StraightSeg, i0: 80, i1: 130 };

/** Lane override kinds for ramp cells. */
export const LANE = { none: 0, up: 1, flat: 2, gap: 3, down: 4 } as const;

export interface StraightProfile {
  seg: StraightSeg;
  n: number;
  /** Road surface at the upstream edge of each cell. */
  level: Int16Array;
  /** 0 flat, 1 slope up (level -> level+1), 2 slope down (level -> level-1). */
  kind: Uint8Array;
  /** Ramp lane override (LANE.*), its surface at the upstream edge, side, water gap, divider flag. */
  lane: Uint8Array;
  laneTop: Int16Array;
  laneSide: Int8Array;
  laneWater: Uint8Array;
  divider: Uint8Array;
}

function sOf(seg: StraightSeg, i: number) {
  return rawToS(SEGMENTS[seg].s0 + i);
}

function build(): { profiles: Record<StraightSeg, StraightProfile>; ramps: RampInfo[]; bridge: SpanInfo; tunnel: SpanInfo } {
  const mk = (seg: StraightSeg): StraightProfile => {
    const n = Math.round(SEGMENTS[seg].len) + 1;
    return {
      seg, n,
      level: new Int16Array(n), kind: new Uint8Array(n),
      lane: new Uint8Array(n), laneTop: new Int16Array(n), laneSide: new Int8Array(n),
      laneWater: new Uint8Array(n), divider: new Uint8Array(n),
    };
  };
  const profiles: Record<StraightSeg, StraightProfile> = { 0: mk(0), 4: mk(4) };

  // ── height steps from hills ──
  const delta: Record<StraightSeg, Int8Array> = { 0: new Int8Array(profiles[0].n), 4: new Int8Array(profiles[4].n) };
  for (const h of HILLS) {
    for (let k = 0; k < h.levels; k++) delta[h.seg][h.i0 + k * HILL_SPACING] = 1;
    const down = h.i0 + (h.levels - 1) * HILL_SPACING + 1 + h.plateau;
    for (let k = 0; k < h.levels; k++) delta[h.seg][down + k * HILL_SPACING] = -1;
  }

  // protected ranges: no height change there
  const protectedRanges: { seg: StraightSeg; a: number; b: number; what: string }[] = [
    { seg: 0, a: START_I - 20, b: START_I + 20, what: "start" },
    { seg: BRIDGE_DEF.seg, a: BRIDGE_DEF.i0 - 6, b: BRIDGE_DEF.i1 + 6, what: "bridge" },
    { seg: TUNNEL_DEF.seg, a: TUNNEL_DEF.i0 - 6, b: TUNNEL_DEF.i1 + 6, what: "tunnel" },
  ];
  for (const r of RAMP_DEFS) {
    protectedRanges.push({
      seg: r.seg, a: r.i0 - RAMP_APPROACH, b: r.i0 + RAMP_UP + 1 + r.gap + RAMP_LANDING + RAMP_RUNOUT, what: "ramp",
    });
  }

  for (const seg of [0, 4] as StraightSeg[]) {
    const p = profiles[seg];
    const dl = delta[seg];
    let lv = ROAD_Y;
    let last = -100;
    for (let i = 0; i < p.n; i++) {
      p.level[i] = lv;
      const d = dl[i];
      if (d !== 0) {
        if (i - last < 3) throw new Error(`road profile: steps too close at seg ${seg} i ${i}`);
        if (i < 10 || i > p.n - 11) throw new Error(`road profile: step near a corner at seg ${seg} i ${i}`);
        for (const r of protectedRanges) {
          if (r.seg === seg && i >= r.a && i <= r.b) throw new Error(`road profile: step inside ${r.what} at seg ${seg} i ${i}`);
        }
        p.kind[i] = d > 0 ? 1 : 2;
        lv += d;
        last = i;
      }
    }
    if (lv !== ROAD_Y) throw new Error(`road profile: seg ${seg} does not return to ROAD_Y`);
  }

  // ── ramps ──
  const ramps: RampInfo[] = RAMP_DEFS.map((r) => {
    const p = profiles[r.seg];
    const R = p.level[r.i0];
    const set = (j: number, kind: number, top: number) => {
      const i = r.i0 + j;
      p.lane[i] = kind;
      p.laneTop[i] = top;
      p.laneSide[i] = r.side;
      p.laneWater[i] = r.water ? 1 : 0;
    };
    for (let j = 0; j < RAMP_UP; j++) set(j, LANE.up, R + j);
    set(RAMP_UP, LANE.flat, R + RAMP_UP); // lip
    const g0 = RAMP_UP + 1;
    for (let j = 0; j < r.gap; j++) set(g0 + j, LANE.gap, R);
    const l0 = g0 + r.gap;
    set(l0, LANE.flat, R + 2);
    set(l0 + 1, LANE.flat, R + 2);
    set(l0 + 2, LANE.flat, R + 2);
    set(l0 + 3, LANE.down, R + 2);
    set(l0 + 4, LANE.flat, R + 1);
    set(l0 + 5, LANE.flat, R + 1);
    set(l0 + 6, LANE.down, R + 1);
    for (let i = r.i0 - 3; i < r.i0 + l0 + RAMP_LANDING; i++) {
      p.divider[i] = 1;
      p.laneSide[i] = r.side;
    }
    return {
      ...r,
      sStart: sOf(r.seg, r.i0 - 0.5),
      sLip: sOf(r.seg, r.i0 + RAMP_UP - 0.5),
      sGapStart: sOf(r.seg, r.i0 + g0 - 0.5),
      sGapEnd: sOf(r.seg, r.i0 + l0 - 0.5),
      sEnd: sOf(r.seg, r.i0 + l0 + RAMP_LANDING - 0.5),
      baseY: R,
    };
  });

  const span = (d: { seg: StraightSeg; i0: number; i1: number }): SpanInfo => ({
    ...d, s0: sOf(d.seg, d.i0 - 0.5), s1: sOf(d.seg, d.i1 + 0.5),
  });
  return { profiles, ramps, bridge: span(BRIDGE_DEF), tunnel: span(TUNNEL_DEF) };
}

const LAYOUT = build();

/** Per-cell profiles of the two long straights. */
export const STRAIGHT_PROFILES = LAYOUT.profiles;
/** Jump ramps in driving order of definition (see sStart for loop position). */
export const RAMPS: readonly RampInfo[] = LAYOUT.ramps;
/** Plank bridge over the pond (west straight). */
export const BRIDGE: SpanInfo = LAYOUT.bridge;
/** Tunnel through the hill (east straight). */
export const TUNNEL: SpanInfo = LAYOUT.tunnel;

/** Straight profile + cell index for a loop s, or null on corners / short straights. */
export function straightCellAt(s: number): { profile: StraightProfile; i: number } | null {
  const raw = sToRaw(s);
  for (const seg of [0, 4] as StraightSeg[]) {
    const g = SEGMENTS[seg];
    const u = raw - g.s0;
    if (u >= -0.5 && u < g.len + 0.5) {
      const p = STRAIGHT_PROFILES[seg];
      return { profile: p, i: Math.max(0, Math.min(p.n - 1, Math.round(u))) };
    }
  }
  return null;
}

/**
 * Main-lane road surface height at loop s (ignores ramp lanes): ROAD_Y on corners,
 * the profile level on straights, fractional across slope cells.
 */
export function roadSurfaceAt(s: number): number {
  const raw = sToRaw(s);
  for (const seg of [0, 4] as StraightSeg[]) {
    const g = SEGMENTS[seg];
    const u = raw - g.s0;
    if (u >= -0.5 && u < g.len + 0.5) {
      const p = STRAIGHT_PROFILES[seg];
      const i = Math.max(0, Math.min(p.n - 1, Math.round(u)));
      const t = Math.min(1, Math.max(0, u - (i - 0.5)));
      const k = p.kind[i];
      return p.level[i] + (k === 1 ? t : k === 2 ? -t : 0);
    }
  }
  return ROAD_Y;
}

/** True when loop s lies inside [a, b] (handles wrap-around). */
export function sInRange(s: number, a: number, b: number): boolean {
  return a <= b ? s >= a && s <= b : s >= a || s <= b;
}
