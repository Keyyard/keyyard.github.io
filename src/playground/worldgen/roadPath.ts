import type { RoadPath, RoadSample } from "../core";

/**
 * The career road: a closed, one-way rounded-rectangle circuit ("stadium").
 *
 *   - Two long straights parallel to z: west (x = -95.5, driven toward +z) and
 *     east (x = 96.5, driven toward -z), 388 blocks each.
 *   - Two short straights parallel to x at z = 470.5 (driven +x) and z = -29.5
 *     (driven -x), 80 blocks each.
 *   - Four quarter-circle corners of radius 56. Every corner is a LEFT turn, so the
 *     outside of the loop is always on the driver's right.
 *
 * Centerlines sit on cell centres (x.5 / z.5) so lateral offsets of cells on the
 * straights are whole numbers. The start line (s = 0) is 60 blocks into the west
 * straight. Fixed by code, independent of the world seed.
 */

/** Loop centre and half extents (centerline) and corner radius. */
export const LOOP = {
  cx: 0.5,
  cz: 220.5,
  halfX: 96,
  halfZ: 250,
  radius: 56,
  /** Arc length from the start of the west straight to the start line. */
  startOffset: 60,
} as const;

/** Half width of the asphalt (7 blocks). Edge blocks occupy 3.5 < |lateral| <= 4.5. */
export const ROAD_HALF_WIDTH = 3.5;
/** Outer limit of the road_edge strip (lateral distance from the centerline). */
export const ROAD_EDGE_OUTER = 4.5;

/** Extra projection data used by the generator (lateral offset, segment). */
export interface RoadProjection extends RoadSample {
  /** Signed lateral distance from the centerline, positive toward the OUTSIDE of the loop (driver's right). */
  d: number;
  /** Segment index 0..7 (see SEGMENTS). */
  seg: number;
  /** Distance along that segment from its start. */
  u: number;
}

interface Segment {
  kind: "line" | "arc";
  /** Raw arc length (from the start of segment 0) where this segment begins. */
  s0: number;
  len: number;
  // line: start point + unit tangent
  ax: number; az: number; tx: number; tz: number;
  // arc: centre, start angle (angle decreases along the drive), quadrant signs
  cx: number; cz: number; th0: number; qx: number; qz: number;
  yaw: number;
}

const { cx: CX, cz: CZ, halfX: HX, halfZ: HZ, radius: R, startOffset: S_OFF } = LOOP;
const XW = CX - HX, XE = CX + HX, ZS = CZ - HZ, ZN = CZ + HZ;

const line = (ax: number, az: number, bx: number, bz: number): Segment => {
  const len = Math.hypot(bx - ax, bz - az);
  const tx = (bx - ax) / len, tz = (bz - az) / len;
  return { kind: "line", s0: 0, len, ax, az, tx, tz, cx: 0, cz: 0, th0: 0, qx: 0, qz: 0, yaw: Math.atan2(-tx, -tz) };
};
const arc = (cx: number, cz: number, th0: number, qx: number, qz: number): Segment => ({
  kind: "arc", s0: 0, len: (Math.PI / 2) * R, ax: 0, az: 0, tx: 0, tz: 0, cx, cz, th0, qx, qz, yaw: 0,
});

/** In driving order, starting at the beginning of the west straight. */
export const SEGMENTS: readonly Segment[] = (() => {
  const segs = [
    line(XW, ZS + R, XW, ZN - R), // 0 west straight, +z
    arc(XW + R, ZN - R, Math.PI, -1, 1), // 1 NW corner
    line(XW + R, ZN, XE - R, ZN), // 2 north straight, +x
    arc(XE - R, ZN - R, Math.PI / 2, 1, 1), // 3 NE corner
    line(XE, ZN - R, XE, ZS + R), // 4 east straight, -z
    arc(XE - R, ZS + R, 0, 1, -1), // 5 SE corner
    line(XE - R, ZS, XW + R, ZS), // 6 south straight, -x
    arc(XW + R, ZS + R, -Math.PI / 2, -1, -1), // 7 SW corner
  ];
  let s = 0;
  for (const g of segs) {
    g.s0 = s;
    s += g.len;
  }
  return segs;
})();

const LENGTH = SEGMENTS.reduce((a, g) => a + g.len, 0);

/** Raw arc length (from the start of segment 0) -> loop s (from the start line), wrapped to [0, length). */
export function rawToS(raw: number): number {
  let s = (raw - S_OFF) % LENGTH;
  if (s < 0) s += LENGTH;
  return s;
}

/** Loop s -> raw arc length from the start of segment 0, in [0, length). */
export function sToRaw(s: number): number {
  let r = (s + S_OFF) % LENGTH;
  if (r < 0) r += LENGTH;
  return r;
}

function wrapYaw(a: number) {
  a = (a + Math.PI) % (Math.PI * 2);
  if (a < 0) a += Math.PI * 2;
  return a - Math.PI;
}

function writeSeg(g: Segment, seg: number, u: number, out: RoadProjection | RoadSample) {
  if (g.kind === "line") {
    out.x = g.ax + g.tx * u;
    out.z = g.az + g.tz * u;
    out.yaw = g.yaw;
  } else {
    const th = g.th0 - u / R;
    out.x = g.cx + R * Math.cos(th);
    out.z = g.cz + R * Math.sin(th);
    out.yaw = wrapYaw(-th);
  }
  out.s = rawToS(g.s0 + u);
  if ("seg" in out) {
    out.seg = seg;
    out.u = u;
  }
}

function sample(s: number, out?: RoadSample): RoadSample {
  const o = out ?? { x: 0, z: 0, yaw: 0, s: 0 };
  const raw = sToRaw(s);
  let i = SEGMENTS.length - 1;
  for (let k = 0; k < SEGMENTS.length; k++) {
    if (raw < SEGMENTS[k].s0 + SEGMENTS[k].len) {
      i = k;
      break;
    }
  }
  const g = SEGMENTS[i];
  writeSeg(g, i, Math.min(g.len, Math.max(0, raw - g.s0)), o);
  return o;
}

/**
 * Closest centerline point to (x, z), with the signed lateral offset (positive =
 * outside of the loop). Analytic per segment, allocation free with `out`.
 */
export function projectRoad(x: number, z: number, out?: RoadProjection): RoadProjection {
  const o = out ?? { x: 0, z: 0, yaw: 0, s: 0, d: 0, seg: 0, u: 0 };
  let best = Infinity, bestSeg = 0, bestU = 0;
  for (let i = 0; i < SEGMENTS.length; i++) {
    const g = SEGMENTS[i];
    if (g.kind === "line") {
      let u = (x - g.ax) * g.tx + (z - g.az) * g.tz;
      u = u < 0 ? 0 : u > g.len ? g.len : u;
      const dx = x - (g.ax + g.tx * u), dz = z - (g.az + g.tz * u);
      const d2 = dx * dx + dz * dz;
      if (d2 < best) { best = d2; bestSeg = i; bestU = u; }
    } else {
      const vx = x - g.cx, vz = z - g.cz;
      // closest point lies inside the arc only when (x, z) is in the arc's quadrant;
      // otherwise an endpoint wins, and the endpoints belong to the adjacent lines
      if (vx * g.qx < 0 || vz * g.qz < 0) continue;
      const r = Math.hypot(vx, vz);
      const dr = r - R;
      const d2 = dr * dr;
      if (d2 < best) {
        let th = Math.atan2(vz, vx);
        if (th > g.th0 + 1e-9) th -= Math.PI * 2;
        let u = (g.th0 - th) * R;
        u = u < 0 ? 0 : u > g.len ? g.len : u;
        best = d2; bestSeg = i; bestU = u;
      }
    }
  }
  const g = SEGMENTS[bestSeg];
  writeSeg(g, bestSeg, bestU, o);
  // outward (driver's right) = (cos yaw, -sin yaw)
  o.d = (x - o.x) * Math.cos(o.yaw) - (z - o.z) * Math.sin(o.yaw);
  return o;
}

/** Driver's right / loop outside unit vector for a driving yaw. */
export function roadRight(yaw: number): [number, number] {
  return [Math.cos(yaw), -Math.sin(yaw)];
}

let path: RoadPath | null = null;

/** The loop road (module singleton, fixed by code). */
export function getRoadPath(): RoadPath {
  if (path === null) {
    path = {
      length: LENGTH,
      halfWidth: ROAD_HALF_WIDTH,
      sample,
      nearest: (x: number, z: number, out?: RoadSample) => {
        const p = projectRoad(x, z, scratch);
        const o = out ?? { x: 0, z: 0, yaw: 0, s: 0 };
        o.x = p.x;
        o.z = p.z;
        o.yaw = p.yaw;
        o.s = p.s;
        return o;
      },
    };
  }
  return path;
}

const scratch: RoadProjection = { x: 0, z: 0, yaw: 0, s: 0, d: 0, seg: 0, u: 0 };
