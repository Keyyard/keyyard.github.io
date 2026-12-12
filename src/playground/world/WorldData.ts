import { CHUNK, CHUNK_VOLUME, WORLD_BOUNDS } from "../core";
import type { ChunkData } from "../core";
import { BLOCK } from "./blocks";

export interface WorldBounds {
  minX: number; maxX: number;
  minY: number; maxY: number;
  minZ: number; maxZ: number;
}

export const chunkKey = (cx: number, cy: number, cz: number) => `${cx},${cy},${cz}`;

export function parseChunkKey(key: string): [number, number, number] {
  const p = key.split(",");
  return [Number(p[0]), Number(p[1]), Number(p[2])];
}

const OFF = 512;
const numKey = (cx: number, cy: number, cz: number) => cx + OFF + 1024 * (cy + OFF) + 1048576 * (cz + OFF);
const STONE_ID = BLOCK.stone.id;

interface Entry {
  data: ChunkData;
  key: string;
}

/**
 * Sparse voxel store. Coordinates passed to get/set must be integers
 * (use Math.floor first). Out of bounds = air, below minY = solid stone.
 */
export class WorldData {
  readonly chunks = new Map<string, ChunkData>();
  /** Chunk keys whose mesh must be rebuilt. */
  readonly dirty = new Set<string>();
  readonly bounds: WorldBounds;

  private readonly fast = new Map<number, Entry>();
  private last: Entry | null = null;

  constructor(bounds: WorldBounds = { ...WORLD_BOUNDS }) {
    this.bounds = bounds;
  }

  get chunkCount() {
    return this.chunks.size;
  }

  inBounds(x: number, y: number, z: number) {
    const b = this.bounds;
    return x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY && z >= b.minZ && z <= b.maxZ;
  }

  get(x: number, y: number, z: number): number {
    const b = this.bounds;
    if (y < b.minY) return STONE_ID;
    if (x < b.minX || x > b.maxX || y > b.maxY || z < b.minZ || z > b.maxZ) return 0;
    const cx = x >> 4, cy = y >> 4, cz = z >> 4;
    let e = this.last;
    if (e === null || e.data.cx !== cx || e.data.cy !== cy || e.data.cz !== cz) {
      const f = this.fast.get(numKey(cx, cy, cz));
      if (f === undefined) return 0;
      e = f;
      this.last = f;
    }
    return e.data.blocks[((y & 15) << 8) | ((z & 15) << 4) | (x & 15)];
  }

  private entry(cx: number, cy: number, cz: number, create: boolean): Entry | null {
    const e = this.last;
    if (e !== null && e.data.cx === cx && e.data.cy === cy && e.data.cz === cz) return e;
    const nk = numKey(cx, cy, cz);
    let f = this.fast.get(nk);
    if (f === undefined) {
      if (!create) return null;
      const key = chunkKey(cx, cy, cz);
      const data: ChunkData = { cx, cy, cz, blocks: new Uint8Array(CHUNK_VOLUME) };
      f = { data, key };
      this.fast.set(nk, f);
      this.chunks.set(key, data);
      this.dirty.add(key);
    }
    this.last = f;
    return f;
  }

  getChunk(cx: number, cy: number, cz: number): ChunkData | undefined {
    return this.fast.get(numKey(cx, cy, cz))?.data;
  }

  ensureChunk(cx: number, cy: number, cz: number): ChunkData {
    return (this.entry(cx, cy, cz, true) as Entry).data;
  }

  /** Returns true when the block changed. Out of bounds writes are ignored. */
  set(x: number, y: number, z: number, id: number): boolean {
    if (!this.inBounds(x, y, z)) return false;
    const cx = x >> 4, cy = y >> 4, cz = z >> 4;
    const e = this.entry(cx, cy, cz, id !== 0);
    if (e === null) return false;
    const lx = x & 15, ly = y & 15, lz = z & 15;
    const idx = (ly << 8) | (lz << 4) | lx;
    const blocks = e.data.blocks;
    if (blocks[idx] === id) return false;
    blocks[idx] = id;
    this.dirty.add(e.key);
    // Neighbor chunks (incl. diagonals) are affected through AO / face culling.
    const ex = lx === 0 ? -1 : lx === 15 ? 1 : 0;
    const ey = ly === 0 ? -1 : ly === 15 ? 1 : 0;
    const ez = lz === 0 ? -1 : lz === 15 ? 1 : 0;
    if ((ex | ey | ez) !== 0) {
      for (let i = 0; i <= (ex !== 0 ? 1 : 0); i++) {
        for (let j = 0; j <= (ey !== 0 ? 1 : 0); j++) {
          for (let k = 0; k <= (ez !== 0 ? 1 : 0); k++) {
            if (i + j + k === 0) continue;
            const n = this.fast.get(numKey(cx + (i ? ex : 0), cy + (j ? ey : 0), cz + (k ? ez : 0)));
            if (n !== undefined) this.dirty.add(n.key);
          }
        }
      }
    }
    return true;
  }

  /**
   * Bulk write of y0..y1 (inclusive) in one column. Does NOT mark chunks dirty:
   * call `markAllDirty()` afterwards. Used by world generation for speed.
   */
  fillColumn(x: number, z: number, y0: number, y1: number, id: number) {
    const b = this.bounds;
    if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) return;
    if (y0 < b.minY) y0 = b.minY;
    if (y1 > b.maxY) y1 = b.maxY;
    const cx = x >> 4, cz = z >> 4;
    const lxz = ((z & 15) << 4) | (x & 15);
    let y = y0;
    while (y <= y1) {
      const cy = y >> 4;
      const top = Math.min(y1, (cy << 4) + 15);
      const e = this.entry(cx, cy, cz, id !== 0);
      if (e !== null) {
        const blocks = e.data.blocks;
        for (let yy = y; yy <= top; yy++) blocks[((yy & 15) << 8) | lxz] = id;
      }
      y = top + 1;
    }
  }

  forEachChunk(cb: (chunk: ChunkData, key: string) => void) {
    this.chunks.forEach(cb);
  }

  markDirty(key: string) {
    if (this.chunks.has(key)) this.dirty.add(key);
  }

  markAllDirty() {
    this.chunks.forEach((_c, key) => this.dirty.add(key));
  }

  /** Number of non-air blocks (O(chunks * 4096)). */
  countBlocks(): number {
    let n = 0;
    this.chunks.forEach((c) => {
      const b = c.blocks;
      for (let i = 0; i < b.length; i++) if (b[i] !== 0) n++;
    });
    return n;
  }

  clear() {
    this.chunks.clear();
    this.fast.clear();
    this.dirty.clear();
    this.last = null;
  }
}
