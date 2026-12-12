import { BufferAttribute, BufferGeometry, Color } from "three";
import type { ChunkData } from "../core";
import { BLOCKS, SLOPE_FACING } from "./blocks";
import type { WorldData } from "./WorldData";

export interface MeshResult {
  opaque: BufferGeometry | null;
  /** Color attribute has 4 components (rgba) here. */
  transparent: BufferGeometry | null;
}

// ─── per-block lookup tables (built once) ───────────────────────
const opaqueT = new Uint8Array(256);
const transT = new Uint8Array(256);
const emisT = new Float32Array(256);
const alphaT = new Float32Array(256);
/**
 * hideT[b * 6 + f] = 1 when a slope `b` covers the face of a neighbouring cube whose
 * outward direction is f (f = axis * 2 + (sign > 0 ? 0 : 1)). A wedge's only full
 * faces are its bottom and its high (back) side.
 */
const hideT = new Uint8Array(256 * 6);
/** linear rgb for [top, side, bottom] per block: index id*9 + group*3 */
const colorT = new Float32Array(256 * 9);
{
  const c = new Color();
  for (const b of BLOCKS) {
    opaqueT[b.id] = b.opaque ? 1 : 0;
    transT[b.id] = b.transparent !== undefined ? 1 : 0;
    emisT[b.id] = b.emissive ?? 0;
    alphaT[b.id] = b.transparent ?? 1;
    const sf = SLOPE_FACING[b.id];
    if (sf !== 0) {
      hideT[b.id * 6 + 2] = 1; // cube below the slope: its +y face touches the slope bottom
      // cube on the high side: its face pointing back at the slope (opposite of facing)
      hideT[b.id * 6 + (sf === 1 ? 4 : sf === 2 ? 1 : sf === 3 ? 5 : 0)] = 1; // n:+z e:-x s:-z w:+x
    }
    const groups = [b.colors.top, b.colors.side, b.colors.bottom];
    for (let g = 0; g < 3; g++) {
      c.set(groups[g]);
      colorT[b.id * 9 + g * 3] = c.r;
      colorT[b.id * 9 + g * 3 + 1] = c.g;
      colorT[b.id * 9 + g * 3 + 2] = c.b;
    }
  }
}

const AO_LEVEL = [0.5, 0.6, 0.8, 1.0];

// ─── growable geometry buffer ───────────────────────────────────
class Builder {
  cap = 2048;
  pos = new Float32Array(this.cap * 3);
  nor = new Float32Array(this.cap * 3);
  col: Float32Array;
  uv = new Float32Array(this.cap * 2);
  bid = new Float32Array(this.cap);
  idx = new Uint32Array(this.cap * 2);
  vCount = 0;
  iCount = 0;
  constructor(readonly colorSize: 3 | 4) {
    this.col = new Float32Array(this.cap * colorSize);
  }
  reset() {
    this.vCount = 0;
    this.iCount = 0;
  }
  private grow() {
    const cap = this.cap * 2;
    const g = (a: Float32Array, k: number) => {
      const n = new Float32Array(cap * k);
      n.set(a);
      return n;
    };
    this.pos = g(this.pos, 3);
    this.nor = g(this.nor, 3);
    this.col = g(this.col, this.colorSize);
    this.uv = g(this.uv, 2);
    this.bid = g(this.bid, 1);
    const idx = new Uint32Array(cap * 2);
    idx.set(this.idx);
    this.idx = idx;
    this.cap = cap;
  }
  ensure() {
    while (this.vCount + 4 > this.cap || this.iCount + 6 > this.idx.length) this.grow();
  }
  toGeometry(): BufferGeometry | null {
    if (this.vCount === 0) return null;
    const n = this.vCount;
    const g = new BufferGeometry();
    g.setAttribute("position", new BufferAttribute(this.pos.slice(0, n * 3), 3));
    g.setAttribute("normal", new BufferAttribute(this.nor.slice(0, n * 3), 3));
    g.setAttribute("color", new BufferAttribute(this.col.slice(0, n * this.colorSize), this.colorSize));
    g.setAttribute("uv", new BufferAttribute(this.uv.slice(0, n * 2), 2));
    g.setAttribute("blockId", new BufferAttribute(this.bid.slice(0, n), 1));
    const ic = this.iCount;
    g.setIndex(
      new BufferAttribute(n < 65536 ? new Uint16Array(this.idx.subarray(0, ic)) : this.idx.slice(0, ic), 1),
    );
    return g;
  }
}

const opaqueB = new Builder(3);
const transB = new Builder(4);

// ─── padded (18^3) block copy so AO / culling never leaves the array ─
const P = 18;
const PP = P * P;
const pad = new Uint8Array(P * P * P);
const STRIDE = [1, PP, P]; // x, y, z
const mask = new Int32Array(256);
const pp = [0, 0, 0];
const SHADE_X = 0.8;
const SHADE_Z = 0.7;

interface PadInfo { any: boolean; trans: boolean; opaque: boolean; slopes: boolean }

function fillPad(world: WorldData, chunk: ChunkData): PadInfo {
  const ox = chunk.cx << 4, oy = chunk.cy << 4, oz = chunk.cz << 4;
  const src = chunk.blocks;
  let any = false, trans = false, opaque = false, slopes = false;
  for (let y = 0; y < 16; y++) {
    for (let z = 0; z < 16; z++) {
      const s = (y << 8) | (z << 4);
      const d = (y + 1) * PP + (z + 1) * P + 1;
      for (let x = 0; x < 16; x++) {
        const id = src[s + x];
        pad[d + x] = id;
        if (id !== 0) {
          any = true;
          if (transT[id]) trans = true;
          else opaque = true;
          if (SLOPE_FACING[id] !== 0) slopes = true;
        }
      }
    }
  }
  if (!any) return { any, trans, opaque, slopes };
  for (let py = 0; py < P; py++) {
    const yEdge = py === 0 || py === 17;
    for (let pz = 0; pz < P; pz++) {
      const zEdge = pz === 0 || pz === 17;
      const base = py * PP + pz * P;
      if (yEdge || zEdge) {
        for (let px = 0; px < P; px++) pad[base + px] = world.get(ox + px - 1, oy + py - 1, oz + pz - 1);
      } else {
        pad[base] = world.get(ox - 1, oy + py - 1, oz + pz - 1);
        pad[base + 17] = world.get(ox + 16, oy + py - 1, oz + pz - 1);
      }
    }
  }
  return { any, trans, opaque, slopes };
}

function runPass(pass: 0 | 1, out: Builder) {
  for (let d = 0; d < 3; d++) {
    const u = (d + 1) % 3;
    const v = (d + 2) % 3;
    const sd = STRIDE[d], su = STRIDE[u], sv = STRIDE[v];
    for (let s = 1; s >= -1; s -= 2) {
      const nOff = s * sd;
      const hideF = d * 2 + (s > 0 ? 0 : 1);
      for (let sl = 0; sl < 16; sl++) {
        let any = false;
        for (let vi = 0; vi < 16; vi++) {
          let base = sd * (sl + 1) + su + sv * (vi + 1);
          for (let ui = 0; ui < 16; ui++, base += su) {
            const a = pad[base];
            let m = 0;
            if (a !== 0 && SLOPE_FACING[a] === 0 && (transT[a] === 1) === (pass === 1)) {
              const n = base + nOff;
              const b = pad[n];
              if (b !== a && opaqueT[b] === 0 && hideT[b * 6 + hideF] === 0) {
                let ao = 255;
                if (pass === 0 && emisT[a] === 0) {
                  const um = opaqueT[pad[n - su]], up = opaqueT[pad[n + su]];
                  const vm = opaqueT[pad[n - sv]], vp = opaqueT[pad[n + sv]];
                  const c00 = opaqueT[pad[n - su - sv]], c10 = opaqueT[pad[n + su - sv]];
                  const c11 = opaqueT[pad[n + su + sv]], c01 = opaqueT[pad[n - su + sv]];
                  const a0 = um && vm ? 0 : 3 - (um + vm + c00);
                  const a1 = up && vm ? 0 : 3 - (up + vm + c10);
                  const a2 = up && vp ? 0 : 3 - (up + vp + c11);
                  const a3 = um && vp ? 0 : 3 - (um + vp + c01);
                  ao = a0 | (a1 << 2) | (a2 << 4) | (a3 << 6);
                }
                m = a | (ao << 8);
                any = true;
              }
            }
            mask[vi * 16 + ui] = m;
          }
        }
        if (!any) continue;
        for (let vi = 0; vi < 16; vi++) {
          for (let ui = 0; ui < 16; ui++) {
            const m = mask[vi * 16 + ui];
            if (m === 0) continue;
            const ao = m >> 8;
            const k0 = ao & 3, k1 = (ao >> 2) & 3, k2 = (ao >> 4) & 3, k3 = (ao >> 6) & 3;
            let qw = 1;
            if (k0 === k1 && k3 === k2) while (ui + qw < 16 && mask[vi * 16 + ui + qw] === m) qw++;
            let qh = 1;
            if (k0 === k3 && k1 === k2) {
              outer: while (vi + qh < 16) {
                const row = (vi + qh) * 16 + ui;
                for (let i = 0; i < qw; i++) if (mask[row + i] !== m) break outer;
                qh++;
              }
            }
            for (let j = 0; j < qh; j++) for (let i = 0; i < qw; i++) mask[(vi + j) * 16 + ui + i] = 0;
            emitQuad(out, d, u, v, s, sl, ui, vi, qw, qh, m & 255, k0, k1, k2, k3);
          }
        }
      }
    }
  }
}

function emitQuad(
  o: Builder, d: number, u: number, v: number, s: number, sl: number,
  u0: number, v0: number, qw: number, qh: number, id: number,
  k0: number, k1: number, k2: number, k3: number,
) {
  o.ensure();
  const vc = o.vCount;
  const plane = s > 0 ? sl + 1 : sl;
  const group = d === 1 ? (s > 0 ? 0 : 2) : 1;
  const shade = d === 0 ? SHADE_X : d === 2 ? SHADE_Z : s > 0 ? 1 : 0.5;
  const emissive = emisT[id] > 0;
  const ci = id * 9 + group * 3;
  const r = colorT[ci], g = colorT[ci + 1], b = colorT[ci + 2];
  const alpha = alphaT[id];
  const cs = o.colorSize;
  const nx = d === 0 ? s : 0, ny = d === 1 ? s : 0, nz = d === 2 ? s : 0;
  for (let k = 0; k < 4; k++) {
    const hu = k === 1 || k === 2 ? qw : 0;
    const hv = k >= 2 ? qh : 0;
    pp[d] = plane;
    pp[u] = u0 + hu;
    pp[v] = v0 + hv;
    const vi = vc + k;
    o.pos[vi * 3] = pp[0];
    o.pos[vi * 3 + 1] = pp[1];
    o.pos[vi * 3 + 2] = pp[2];
    o.nor[vi * 3] = nx;
    o.nor[vi * 3 + 1] = ny;
    o.nor[vi * 3 + 2] = nz;
    const lvl = emissive ? 1 : shade * AO_LEVEL[k === 0 ? k0 : k === 1 ? k1 : k === 2 ? k2 : k3];
    o.col[vi * cs] = r * lvl;
    o.col[vi * cs + 1] = g * lvl;
    o.col[vi * cs + 2] = b * lvl;
    if (cs === 4) o.col[vi * 4 + 3] = alpha;
    if (d === 2) {
      o.uv[vi * 2] = hu;
      o.uv[vi * 2 + 1] = hv;
    } else {
      o.uv[vi * 2] = hv;
      o.uv[vi * 2 + 1] = hu;
    }
    o.bid[vi] = id;
  }
  const ix = o.iCount;
  const idx = o.idx;
  // split along the diagonal that holds the darker corner (smaller AO sum)
  const flip = k0 + k2 > k1 + k3;
  if (s > 0) {
    if (!flip) { idx[ix] = vc; idx[ix + 1] = vc + 1; idx[ix + 2] = vc + 2; idx[ix + 3] = vc; idx[ix + 4] = vc + 2; idx[ix + 5] = vc + 3; }
    else { idx[ix] = vc + 1; idx[ix + 1] = vc + 2; idx[ix + 2] = vc + 3; idx[ix + 3] = vc + 1; idx[ix + 4] = vc + 3; idx[ix + 5] = vc; }
  } else if (!flip) {
    idx[ix] = vc; idx[ix + 1] = vc + 2; idx[ix + 2] = vc + 1; idx[ix + 3] = vc; idx[ix + 4] = vc + 3; idx[ix + 5] = vc + 2;
  } else {
    idx[ix] = vc + 1; idx[ix + 1] = vc + 3; idx[ix + 2] = vc + 2; idx[ix + 3] = vc + 1; idx[ix + 4] = vc; idx[ix + 5] = vc + 3;
  }
  o.vCount += 4;
  o.iCount += 6;
}

// ─── slopes (wedges): emitted per cell, never greedy-merged ─────
interface SlopeFace {
  /** 3 or 4 corners in cell space (0..1), CCW seen from outside. */
  pos: number[];
  uv: number[];
  normal: [number, number, number];
  /** 0 top, 1 side, 2 bottom color group. */
  group: number;
  shade: number;
  /** Pad offset of the neighbour that can hide this face. */
  nOff: number;
  /** 0 never culled, 1 culled by an opaque neighbour, 2 also by a same-facing slope beside it. */
  cull: number;
}

const SHADE_SLOPE_TOP = 0.95;

interface CanonFace {
  pos: number[];
  uv: number[];
  n: [number, number, number];
  group: number;
  dir: [number, number, number];
  cull: number;
}

/** Wedge facing +z (rises toward +z). Other facings are rotations of it. */
const CANON: CanonFace[] = [
  // sloped top
  { pos: [0, 0, 0, 0, 1, 1, 1, 1, 1, 1, 0, 0], uv: [0, 0, 0, 1, 1, 1, 1, 0], n: [0, Math.SQRT1_2, -Math.SQRT1_2], group: 0, dir: [0, 0, 0], cull: 0 },
  // back (high side, z = 1)
  { pos: [0, 0, 1, 1, 0, 1, 1, 1, 1, 0, 1, 1], uv: [0, 0, 1, 0, 1, 1, 0, 1], n: [0, 0, 1], group: 1, dir: [0, 0, 1], cull: 1 },
  // bottom
  { pos: [0, 0, 0, 1, 0, 0, 1, 0, 1, 0, 0, 1], uv: [0, 0, 1, 0, 1, 1, 0, 1], n: [0, -1, 0], group: 2, dir: [0, -1, 0], cull: 1 },
  // triangle side x = 0
  { pos: [0, 0, 0, 0, 0, 1, 0, 1, 1], uv: [0, 0, 1, 0, 1, 1], n: [-1, 0, 0], group: 1, dir: [-1, 0, 0], cull: 2 },
  // triangle side x = 1
  { pos: [1, 0, 0, 1, 1, 1, 1, 0, 1], uv: [0, 0, 1, 1, 1, 0], n: [1, 0, 0], group: 1, dir: [1, 0, 0], cull: 2 },
];

/** Rotate a canonical (x, z) about the vertical axis for facing code 1..4 (n, e, s, w). */
function rotXZ(code: number, x: number, z: number, point: boolean): [number, number] {
  const c = point ? 1 : 0; // points turn around the cell centre, directions around 0
  switch (code) {
    case 1: return [c - x, c - z]; // n: half turn
    case 2: return [z, c - x]; // e: +z -> +x
    case 4: return [c - z, x]; // w: +z -> -x
    default: return [x, z]; // s
  }
}

/** SLOPE_FACES[code] = faces for facing code 1..4. */
const SLOPE_FACES: SlopeFace[][] = [[]];
for (let code = 1; code <= 4; code++) {
  SLOPE_FACES.push(
    CANON.map((f) => {
      const pos: number[] = [];
      for (let i = 0; i < f.pos.length; i += 3) {
        const [x, z] = rotXZ(code, f.pos[i], f.pos[i + 2], true);
        pos.push(x, f.pos[i + 1], z);
      }
      const [nx, nz] = rotXZ(code, f.n[0], f.n[2], false);
      const [dx, dz] = rotXZ(code, f.dir[0], f.dir[2], false);
      const shade = f.group === 0 ? SHADE_SLOPE_TOP : f.group === 2 ? 0.5 : Math.abs(nx) > 0.5 ? SHADE_X : SHADE_Z;
      return {
        pos,
        uv: f.uv,
        normal: [nx, f.n[1], nz] as [number, number, number],
        group: f.group,
        shade,
        nOff: dx * STRIDE[0] + f.dir[1] * STRIDE[1] + dz * STRIDE[2],
        cull: f.cull,
      };
    }),
  );
}

function emitSlopes(o: Builder) {
  for (let y = 1; y <= 16; y++) {
    for (let z = 1; z <= 16; z++) {
      let base = y * PP + z * P + 1;
      for (let x = 1; x <= 16; x++, base++) {
        const id = pad[base];
        const code = SLOPE_FACING[id];
        if (code === 0) continue;
        const faces = SLOPE_FACES[code];
        for (let fi = 0; fi < faces.length; fi++) {
          const f = faces[fi];
          if (f.cull !== 0) {
            const nb = pad[base + f.nOff];
            if (opaqueT[nb] === 1) continue;
            if (f.cull === 2 && SLOPE_FACING[nb] === code) continue;
          }
          emitPoly(o, f, x - 1, y - 1, z - 1, id);
        }
      }
    }
  }
}

function emitPoly(o: Builder, f: SlopeFace, x0: number, y0: number, z0: number, id: number) {
  o.ensure();
  const vc = o.vCount;
  const n = f.pos.length / 3;
  const ci = id * 9 + f.group * 3;
  const lvl = emisT[id] > 0 ? 1 : f.shade;
  const r = colorT[ci] * lvl, g = colorT[ci + 1] * lvl, b = colorT[ci + 2] * lvl;
  const cs = o.colorSize;
  for (let k = 0; k < n; k++) {
    const vi = vc + k;
    o.pos[vi * 3] = x0 + f.pos[k * 3];
    o.pos[vi * 3 + 1] = y0 + f.pos[k * 3 + 1];
    o.pos[vi * 3 + 2] = z0 + f.pos[k * 3 + 2];
    o.nor[vi * 3] = f.normal[0];
    o.nor[vi * 3 + 1] = f.normal[1];
    o.nor[vi * 3 + 2] = f.normal[2];
    o.col[vi * cs] = r;
    o.col[vi * cs + 1] = g;
    o.col[vi * cs + 2] = b;
    if (cs === 4) o.col[vi * 4 + 3] = alphaT[id];
    o.uv[vi * 2] = f.uv[k * 2];
    o.uv[vi * 2 + 1] = f.uv[k * 2 + 1];
    o.bid[vi] = id;
  }
  const ix = o.iCount;
  const idx = o.idx;
  idx[ix] = vc; idx[ix + 1] = vc + 1; idx[ix + 2] = vc + 2;
  if (n === 4) {
    idx[ix + 3] = vc; idx[ix + 4] = vc + 2; idx[ix + 5] = vc + 3;
    o.iCount += 6;
  } else {
    o.iCount += 3;
  }
  o.vCount += n;
}

/**
 * Greedy-mesh one chunk (cubes) plus per-cell wedges for slope blocks. Geometry is in chunk-local coordinates (0..16);
 * position the Mesh at (cx*16, cy*16, cz*16). Caller owns / disposes results.
 */
export function meshChunk(world: WorldData, chunk: ChunkData): MeshResult {
  const info = fillPad(world, chunk);
  if (!info.any) return { opaque: null, transparent: null };
  let opaque: BufferGeometry | null = null;
  let transparent: BufferGeometry | null = null;
  if (info.opaque) {
    opaqueB.reset();
    runPass(0, opaqueB);
    if (info.slopes) emitSlopes(opaqueB);
    opaque = opaqueB.toGeometry();
  }
  if (info.trans) {
    transB.reset();
    runPass(1, transB);
    transparent = transB.toGeometry();
  }
  return { opaque, transparent };
}
