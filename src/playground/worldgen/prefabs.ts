import type { Vec3 } from "../core";
import { hash2 } from "../core";
import { BLOCK } from "../world/blocks";

export type SetBlock = (x: number, y: number, z: number, id: number) => void;
/** `rot` = number of quarter turns (0..3) around the origin column. */
export type PrefabFn = (set: SetBlock, origin: Vec3, rot: number) => void;

export interface Prefab {
  name: string;
  /** Unrotated footprint/extent hint (x, y, z) in blocks, anchored at the origin corner (+x,+y,+z). */
  size: Vec3;
  build: PrefabFn;
}

type Put = (lx: number, ly: number, lz: number, id: number) => void;

const AIR = 0;
const B = {
  log: BLOCK.log.id, planks: BLOCK.planks.id, cobble: BLOCK.cobble.id, lamp: BLOCK.lamp.id,
  glass: BLOCK.glass.id, red: BLOCK.wool_red.id, white: BLOCK.wool_white.id, stone: BLOCK.stone.id,
  stoneDark: BLOCK.stone_dark.id, gold: BLOCK.gold.id, diamond: BLOCK.diamond.id, leaves: BLOCK.leaves.id,
  post: BLOCK.lamp_post.id,
};

/** Rotate a local (x,z) offset by `rot` quarter turns. Rot 1 turns the -z facing toward +x. */
export function rotateOffset(lx: number, lz: number, rot: number): [number, number] {
  switch (rot & 3) {
    case 0: return [lx, lz];
    case 1: return [-lz, lx];
    case 2: return [-lx, -lz];
    default: return [lz, -lx];
  }
}

function local(set: SetBlock, origin: Vec3, rot: number): Put {
  const [ox, oy, oz] = origin;
  return (lx, ly, lz, id) => {
    const [x, z] = rotateOffset(lx, lz, rot);
    set(ox + x, oy + ly, oz + z, id);
  };
}

function box(put: Put, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, id: number) {
  for (let y = y0; y <= y1; y++) for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) put(x, y, z, id);
}

// ─── builders in local space ───────────────────────────────────
function tent(put: Put) {
  // A-frame along z, 5 wide, 5 long, striped red/white, open at the front (z=0)
  for (let z = 0; z < 5; z++) {
    const id = z % 2 === 0 ? B.red : B.white;
    put(0, 0, z, id); put(4, 0, z, id);
    put(1, 1, z, id); put(3, 1, z, id);
    put(2, 2, z, B.white);
    for (let y = 0; y < 2; y++) for (let x = 1 + y; x < 4 - y; x++) put(x, y, z, AIR);
  }
  put(1, 0, 4, B.red); put(2, 0, 4, B.red); put(3, 0, 4, B.red); put(2, 1, 4, B.red); // back wall
}

function campfire(put: Put) {
  put(1, 0, 1, B.log);
  put(1, 1, 1, B.lamp);
  put(0, 0, 1, B.cobble); put(2, 0, 1, B.cobble); put(1, 0, 0, B.cobble); put(1, 0, 2, B.cobble);
  put(0, 0, 0, B.log); put(2, 0, 2, B.log);
}

function house(put: Put) {
  const sx = 7, sz = 6;
  box(put, 0, 0, 0, sx - 1, 0, sz - 1, B.cobble);
  box(put, 1, 0, 1, sx - 2, 0, sz - 2, B.planks);
  box(put, 1, 1, 1, sx - 2, 4, sz - 2, AIR);
  for (let y = 1; y <= 3; y++) {
    for (let x = 0; x < sx; x++) { put(x, y, 0, B.planks); put(x, y, sz - 1, B.planks); }
    for (let z = 0; z < sz; z++) { put(0, y, z, B.planks); put(sx - 1, y, z, B.planks); }
    for (const x of [0, sx - 1]) for (const z of [0, sz - 1]) put(x, y, z, B.log);
  }
  put(3, 1, 0, AIR); put(3, 2, 0, AIR); // door gap (front, -z)
  for (const z of [2, 3]) { put(0, 2, z, B.glass); put(sx - 1, 2, z, B.glass); }
  put(3, 2, sz - 1, B.glass); put(1, 2, 0, B.glass); put(5, 2, 0, B.glass);
  box(put, 0, 4, 0, sx - 1, 4, sz - 1, B.planks);
  box(put, 1, 5, 1, sx - 2, 5, sz - 2, B.planks);
  put(3, 3, 3, B.lamp);
}

function watchtower(put: Put) {
  // tower occupies z 4..8, steps lead up from z 0..3
  for (const x of [0, 4]) for (const z of [4, 8]) box(put, x, 0, z, x, 6, z, B.log);
  box(put, 0, 4, 4, 4, 4, 8, B.planks);
  for (let x = 0; x <= 4; x++) for (const z of [4, 8]) if (!(z === 4 && x === 2)) put(x, 5, z, x % 2 === 0 ? B.log : B.planks);
  for (let z = 4; z <= 8; z++) for (const x of [0, 4]) if (z % 4 !== 0) put(x, 5, z, B.planks);
  put(2, 5, 4, AIR);
  put(2, 5, 6, B.lamp);
  for (let i = 0; i < 4; i++) box(put, 2, 0, i, 2, i, i, B.planks);
}

function oreOutcrop(put: Put) {
  for (let z = 0; z < 5; z++) {
    for (let x = 0; x < 5; x++) {
      const dist = Math.max(Math.abs(x - 2), Math.abs(z - 2));
      const h = 3 - dist + (hash2(x, z, 11) < 0.35 ? 0 : 0);
      for (let y = 0; y < h; y++) put(x, y, z, hash2(x, z, y) < 0.3 ? B.stoneDark : B.stone);
    }
  }
  put(2, 2, 2, B.diamond); put(1, 1, 2, B.gold); put(3, 1, 1, B.gold); put(2, 1, 3, B.diamond); put(3, 0, 3, B.gold);
}

function flagpole(put: Put) {
  put(1, 0, 0, B.cobble);
  box(put, 1, 1, 0, 1, 7, 0, B.log);
  box(put, 2, 5, 0, 3, 7, 0, B.red);
  box(put, 2, 6, 0, 3, 6, 0, B.white);
  put(1, 8, 0, B.lamp);
}

function tree(put: Put, originX: number, originZ: number) {
  const h = 4 + Math.floor(hash2(originX, originZ, 5) * 3); // 4..6
  // canopy first so the trunk wins overlaps
  for (let y = h - 2; y <= h + 1; y++) {
    const r = y >= h ? 1 : 2;
    for (let z = -r; z <= r; z++) {
      for (let x = -r; x <= r; x++) {
        if (r === 2 && Math.abs(x) === 2 && Math.abs(z) === 2 && hash2(x + originX, z + originZ, y) < 0.7) continue;
        if (y === h + 1 && Math.abs(x) + Math.abs(z) > 1) continue;
        put(x, y, z, B.leaves);
      }
    }
  }
  for (let y = 0; y < h; y++) put(0, y, 0, B.log);
}

/** Street lamp: 4-block post, cap, and an arm toward local -z with a lamp hanging under it. */
function lampPost(put: Put) {
  box(put, 0, 0, 0, 0, 3, 0, B.post);
  put(0, 4, 0, B.post);
  put(0, 4, -1, B.post);
  put(0, 3, -1, B.lamp);
}

function camp(put: Put) {
  campfire((x, y, z, id) => put(x + 5, y, z + 1, id));
  tent((x, y, z, id) => put(x, y, z + 4, id));
  tent((x, y, z, id) => put(x + 8, y, z + 4, id));
}

export const PREFABS: Record<string, Prefab> = {
  tent: { name: "tent", size: [5, 3, 5], build: (s, o, r) => tent(local(s, o, r)) },
  campfire: { name: "campfire", size: [3, 2, 3], build: (s, o, r) => campfire(local(s, o, r)) },
  camp: { name: "camp", size: [13, 3, 9], build: (s, o, r) => camp(local(s, o, r)) },
  house: { name: "house", size: [7, 6, 6], build: (s, o, r) => house(local(s, o, r)) },
  watchtower: { name: "watchtower", size: [5, 7, 9], build: (s, o, r) => watchtower(local(s, o, r)) },
  ore_outcrop: { name: "ore_outcrop", size: [5, 3, 5], build: (s, o, r) => oreOutcrop(local(s, o, r)) },
  flagpole: { name: "flagpole", size: [4, 9, 1], build: (s, o, r) => flagpole(local(s, o, r)) },
  /** Origin = post base; the arm and lamp overhang one block toward local -z (rotate it to face the road). */
  lamp_post: { name: "lamp_post", size: [1, 5, 1], build: (s, o, r) => lampPost(local(s, o, r)) },
  tree: {
    name: "tree",
    // origin is the trunk base, canopy extends -2..+2 in x/z
    size: [5, 8, 5],
    build: (s, o, r) => tree(local(s, o, r), o[0], o[2]),
  },
};
