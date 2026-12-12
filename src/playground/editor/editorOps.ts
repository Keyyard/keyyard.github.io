// Pure editing logic (no React, no three): undo history, shape iterators and
// world replacement. Kept free of runtime imports so it can run under node.
import type { Marker, Vec3 } from "../core";
import type { WorldData } from "../world/WorldData";

export const MAX_BATCHES = 200;

export interface Cell {
  x: number;
  y: number;
  z: number;
  prev: number;
  next: number;
}

interface Batch {
  cells: Cell[];
  mBefore: Marker[] | null;
  mAfter: Marker[] | null;
  key?: string;
  time: number;
}

export type SetFn = (x: number, y: number, z: number, id: number) => boolean;

export const cloneMarkers = (m: readonly Marker[]): Marker[] =>
  m.map((x) => ({ ...x, pos: [x.pos[0], x.pos[1], x.pos[2]] as Vec3 }));

/** Replace the contents of `target` without changing its identity. */
export function setMarkersInPlace(target: Marker[], src: readonly Marker[]) {
  const c = cloneMarkers(src);
  target.splice(0, target.length, ...c);
}

const now = () => (typeof performance !== "undefined" ? performance.now() : Date.now());

export class EditHistory {
  readonly undoStack: Batch[] = [];
  readonly redoStack: Batch[] = [];
  onChange: (() => void) | null = null;
  /** Bumped on every committed edit (used for autosave dirtiness). */
  editCount = 0;
  private cur: Batch | null = null;
  private world: WorldData | null = null;

  get canUndo() {
    return this.undoStack.length > 0;
  }
  get canRedo() {
    return this.redoStack.length > 0;
  }
  get active() {
    return this.cur !== null;
  }

  begin(world: WorldData) {
    this.world = world;
    this.cur = { cells: [], mBefore: null, mAfter: null, time: now() };
  }

  /** Write a block inside the open batch. Returns true when the cell changed. */
  set: SetFn = (x, y, z, id) => {
    const cur = this.cur;
    const world = this.world;
    if (!cur || !world) return false;
    const prev = world.get(x, y, z);
    if (prev === id) return false;
    if (!world.set(x, y, z, id)) return false;
    cur.cells.push({ x, y, z, prev, next: id });
    return true;
  };

  /** Close the open batch. Empty batches are dropped. Returns true if pushed. */
  commit(): boolean {
    const cur = this.cur;
    this.cur = null;
    if (!cur || cur.cells.length === 0) return false;
    this.push(cur);
    return true;
  }

  /** begin + fn(set) + commit. */
  edit(world: WorldData, fn: (set: SetFn) => void): boolean {
    this.begin(world);
    fn(this.set);
    return this.commit();
  }

  /**
   * Run `fn` which mutates `markers` in place; records before/after snapshots.
   * Calls sharing a `key` within 1.2 s collapse into one undo step.
   */
  editMarkers(markers: Marker[], fn: () => void, key?: string): boolean {
    const before = cloneMarkers(markers);
    fn();
    const after = cloneMarkers(markers);
    if (JSON.stringify(before) === JSON.stringify(after)) return false;
    const t = now();
    const top = this.undoStack[this.undoStack.length - 1];
    if (key && top && top.key === key && top.cells.length === 0 && t - top.time < 1200) {
      top.mAfter = after;
      top.time = t;
      this.redoStack.length = 0;
      this.editCount++;
      this.onChange?.();
      return true;
    }
    this.push({ cells: [], mBefore: before, mAfter: after, key, time: t });
    return true;
  }

  private push(b: Batch) {
    this.undoStack.push(b);
    if (this.undoStack.length > MAX_BATCHES) this.undoStack.shift();
    this.redoStack.length = 0;
    this.editCount++;
    this.onChange?.();
  }

  undo(world: WorldData, markers: Marker[]): boolean {
    const b = this.undoStack.pop();
    if (!b) return false;
    for (let i = b.cells.length - 1; i >= 0; i--) {
      const c = b.cells[i];
      world.set(c.x, c.y, c.z, c.prev);
    }
    if (b.mBefore) setMarkersInPlace(markers, b.mBefore);
    this.redoStack.push(b);
    this.editCount++;
    this.onChange?.();
    return true;
  }

  redo(world: WorldData, markers: Marker[]): boolean {
    const b = this.redoStack.pop();
    if (!b) return false;
    for (const c of b.cells) world.set(c.x, c.y, c.z, c.next);
    if (b.mAfter) setMarkersInPlace(markers, b.mAfter);
    this.undoStack.push(b);
    this.editCount++;
    this.onChange?.();
    return true;
  }

  clear() {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.cur = null;
    this.onChange?.();
  }
}

// ─── shapes ────────────────────────────────────────────────────
/** Inclusive offsets of a cubic brush of size n centred on a cell. */
export const brushRange = (n: number): [number, number] => [-((n - 1) >> 1), n >> 1];

export function forBrush(c: Vec3, n: number, cb: (x: number, y: number, z: number) => void) {
  const [lo, hi] = brushRange(n);
  for (let y = lo; y <= hi; y++)
    for (let z = lo; z <= hi; z++) for (let x = lo; x <= hi; x++) cb(c[0] + x, c[1] + y, c[2] + z);
}

export function brushBounds(c: Vec3, n: number): { min: Vec3; max: Vec3 } {
  const [lo, hi] = brushRange(n);
  return { min: [c[0] + lo, c[1] + lo, c[2] + lo], max: [c[0] + hi, c[1] + hi, c[2] + hi] };
}

export function forBox(a: Vec3, b: Vec3, cb: (x: number, y: number, z: number) => void) {
  const x0 = Math.min(a[0], b[0]), x1 = Math.max(a[0], b[0]);
  const y0 = Math.min(a[1], b[1]), y1 = Math.max(a[1], b[1]);
  const z0 = Math.min(a[2], b[2]), z1 = Math.max(a[2], b[2]);
  for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) cb(x, y, z);
}

/** 3D Bresenham between two integer cells (inclusive). */
export function forLine(a: Vec3, b: Vec3, cb: (x: number, y: number, z: number) => void) {
  let [x, y, z] = a;
  const dx = Math.abs(b[0] - x), dy = Math.abs(b[1] - y), dz = Math.abs(b[2] - z);
  const sx = b[0] > x ? 1 : -1, sy = b[1] > y ? 1 : -1, sz = b[2] > z ? 1 : -1;
  const dm = Math.max(dx, dy, dz);
  if (dm === 0) {
    cb(x, y, z);
    return;
  }
  let ex = dm / 2, ey = dm / 2, ez = dm / 2;
  for (let i = 0; i <= dm; i++) {
    cb(x, y, z);
    ex -= dx; if (ex < 0) { ex += dm; x += sx; }
    ey -= dy; if (ey < 0) { ey += dm; y += sy; }
    ez -= dz; if (ez < 0) { ez += dm; z += sz; }
  }
}

/** Copy every chunk of `src` into `dst` (replacing it) and flag everything for remeshing. */
export function replaceWorldContents(dst: WorldData, src: WorldData) {
  const oldKeys = Array.from(dst.chunks.keys());
  dst.clear();
  src.chunks.forEach((c) => {
    dst.ensureChunk(c.cx, c.cy, c.cz).blocks.set(c.blocks);
  });
  dst.markAllDirty();
  // chunks that no longer exist must reach the mesher so it drops their meshes
  for (const k of oldKeys) dst.dirty.add(k);
}

let markerCounter = 0;
export function newMarkerId(): string {
  markerCounter++;
  return `m_${Date.now().toString(36)}_${markerCounter.toString(36)}`;
}
