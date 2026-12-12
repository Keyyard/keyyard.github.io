import { CHUNK_VOLUME } from "../core";
import type { Marker, WorldFile } from "../core";
import { BLOCKS, blockByName } from "./blocks";
import { WorldData, chunkKey, parseChunkKey } from "./WorldData";

/** Serialize all non-empty chunks (RLE `[id,count,...]`, palette stored by block name). */
export function serializeWorld(world: WorldData, markers: Marker[], seed: number): WorldFile {
  const chunks: WorldFile["chunks"] = [];
  world.forEachChunk((chunk) => {
    const b = chunk.blocks;
    const rle: number[] = [];
    let run = 1;
    let prev = b[0];
    let empty = prev === 0;
    for (let i = 1; i < CHUNK_VOLUME; i++) {
      const id = b[i];
      if (id !== 0) empty = false;
      if (id === prev) run++;
      else {
        rle.push(prev, run);
        prev = id;
        run = 1;
      }
    }
    rle.push(prev, run);
    if (!empty) chunks.push({ key: chunkKey(chunk.cx, chunk.cy, chunk.cz), rle });
  });
  return {
    version: 1,
    seed,
    palette: BLOCKS.map((b) => b.name),
    chunks,
    markers: markers.map((m) => ({ ...m, pos: [...m.pos] as Marker["pos"] })),
  };
}

/** Rebuilds a world; palette names are remapped to current ids (unknown names become air). */
export function deserializeWorld(file: WorldFile): { world: WorldData; markers: Marker[]; seed: number } {
  const remap = new Uint8Array(256);
  file.palette.forEach((name, i) => {
    remap[i] = blockByName(name)?.id ?? 0;
  });
  const world = new WorldData();
  for (const c of file.chunks) {
    const [cx, cy, cz] = parseChunkKey(c.key);
    const chunk = world.ensureChunk(cx, cy, cz);
    let p = 0;
    for (let i = 0; i + 1 < c.rle.length && p < CHUNK_VOLUME; i += 2) {
      const id = remap[c.rle[i] & 255];
      const n = Math.min(c.rle[i + 1], CHUNK_VOLUME - p);
      if (id !== 0) chunk.blocks.fill(id, p, p + n);
      p += n;
    }
  }
  world.markAllDirty();
  return { world, markers: file.markers.map((m) => ({ ...m })), seed: file.seed };
}

function isWorldFile(j: unknown): j is WorldFile {
  if (typeof j !== "object" || j === null) return false;
  const f = j as Partial<WorldFile>;
  return (
    f.version === 1 &&
    typeof f.seed === "number" &&
    Array.isArray(f.palette) &&
    Array.isArray(f.chunks) &&
    Array.isArray(f.markers)
  );
}

export function parseWorldFile(json: unknown): WorldFile | null {
  return isWorldFile(json) ? json : null;
}

/** Browser only: triggers a download of `name` (default world.json). */
export function downloadWorldFile(file: WorldFile, name = "world.json") {
  const blob = new Blob([JSON.stringify(file)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** null on 404, network error or invalid content. */
export async function loadWorldFile(url: string): Promise<WorldFile | null> {
  try {
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) return null;
    return parseWorldFile(await res.json());
  } catch {
    return null;
  }
}
