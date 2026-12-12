// Side-effecting editor actions shared by the scene and the panel.
import { LOCAL_STORAGE_WORLD_KEY, PLAYER_HALF_EXTENTS, WORLD_BOUNDS, game } from "../core";
import type { Marker, MarkerKind, Vec3, WorldFile } from "../core";
import {
  deserializeWorld,
  downloadWorldFile,
  groundHeight,
  isSolidAt,
  parseWorldFile,
  serializeWorld,
} from "../world";
import type { WorldData } from "../world";
import { generateWorld } from "../worldgen";
import { experiences } from "../../data/experiences";
import { history, editor, setEditor, setStatus, emit } from "./editorStore";
import { newMarkerId, replaceWorldContents, setMarkersInPlace } from "./editorOps";

const UNIQUE_KINDS: MarkerKind[] = ["player_spawn", "bike_spawn"];

export function defaultMarker(kind: MarkerKind, pos: Vec3): Marker {
  const m: Marker = { id: newMarkerId(), kind, pos, yaw: kind === "bike_spawn" ? Math.PI : 0 };
  if (kind === "career_zone") {
    m.radius = 9;
    m.careerIndex = 0;
  }
  if (kind === "year_sign") m.label = String(new Date().getFullYear());
  if (kind === "checkpoint") m.label = "checkpoint";
  return m;
}

export const findMarker = (id: string | null) =>
  id ? game.markers.find((m) => m.id === id) : undefined;

/** Adds a marker (player/bike spawn are unique: they move instead). */
export function placeMarker(kind: MarkerKind, pos: Vec3): Marker {
  let result!: Marker;
  history.editMarkers(game.markers, () => {
    const existing = UNIQUE_KINDS.includes(kind) ? game.markers.find((m) => m.kind === kind) : undefined;
    if (existing) {
      existing.pos = pos;
      result = existing;
    } else {
      result = defaultMarker(kind, pos);
      game.markers.push(result);
    }
  });
  setEditor({ selectedMarker: result.id });
  return result;
}

export function updateMarker(id: string, patch: Partial<Marker>, key = "edit") {
  history.editMarkers(
    game.markers,
    () => {
      const m = findMarker(id);
      if (m) Object.assign(m, patch);
    },
    `${key}:${id}`,
  );
  emit();
}

export function nudgeMarker(id: string, dx: number, dy: number, dz: number) {
  const m = findMarker(id);
  if (!m) return;
  updateMarker(id, { pos: [m.pos[0] + dx, m.pos[1] + dy, m.pos[2] + dz] }, "nudge");
}

export function deleteMarker(id: string) {
  history.editMarkers(game.markers, () => {
    const i = game.markers.findIndex((m) => m.id === id);
    if (i >= 0) game.markers.splice(i, 1);
  });
  if (editor.selectedMarker === id) setEditor({ selectedMarker: null });
}

export function undo(world: WorldData) {
  if (history.undo(world, game.markers) && editor.selectedMarker && !findMarker(editor.selectedMarker))
    editor.selectedMarker = null;
  emit();
}

export function redo(world: WorldData) {
  if (history.redo(world, game.markers) && editor.selectedMarker && !findMarker(editor.selectedMarker))
    editor.selectedMarker = null;
  emit();
}

function adoptFile(world: WorldData, file: WorldFile) {
  const res = deserializeWorld(file);
  replaceWorldContents(world, res.world);
  setMarkersInPlace(game.markers, res.markers);
  history.clear();
  setEditor({ seed: res.seed, selectedMarker: null, pendingCorner: null });
}

export function regenerate(world: WorldData, seed: number) {
  const gen = generateWorld(seed, experiences);
  replaceWorldContents(world, gen.world);
  setMarkersInPlace(game.markers, gen.markers);
  history.clear();
  setEditor({ seed, selectedMarker: null, pendingCorner: null, status: `Regenerated seed ${seed}` });
}

export function exportWorld(world: WorldData) {
  downloadWorldFile(serializeWorld(world, game.markers, editor.seed), "world.json");
  setStatus("Exported world.json");
}

export async function importWorldFile(world: WorldData, file: File) {
  try {
    const json: unknown = JSON.parse(await file.text());
    const parsed = parseWorldFile(json);
    if (!parsed) {
      setStatus("Import failed: not a world file");
      return;
    }
    adoptFile(world, parsed);
    setStatus(`Imported ${file.name}`);
  } catch (e) {
    setStatus(`Import failed: ${e instanceof Error ? e.message : "bad JSON"}`);
  }
}

export function hasAutosave(): boolean {
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(LOCAL_STORAGE_WORLD_KEY) !== null;
  } catch {
    return false;
  }
}

export function autosave(world: WorldData): boolean {
  try {
    localStorage.setItem(
      LOCAL_STORAGE_WORLD_KEY,
      JSON.stringify(serializeWorld(world, game.markers, editor.seed)),
    );
    return true;
  } catch {
    return false;
  }
}

export function restoreAutosave(world: WorldData) {
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_WORLD_KEY);
    const parsed = raw ? parseWorldFile(JSON.parse(raw)) : null;
    if (!parsed) {
      setStatus("No valid autosave");
      return;
    }
    adoptFile(world, parsed);
    setStatus("Autosave restored");
  } catch {
    setStatus("Restore failed");
  }
}

/** Put the player under the camera on the ground and aim the game camera. */
export function placePlayerAtCamera(world: WorldData) {
  const [cx, cy, cz] = editor.camPos;
  // Camera inside terrain (flown through the ground): stand on the surface above instead.
  let from = cy;
  while (from < WORLD_BOUNDS.maxY && isSolidAt(world, cx, from, cz)) from += 1;
  const g = groundHeight(world, cx, cz, from);
  // p.pos is the AABB centre: stand on the ground (or keep the eye at the camera when over the void)
  const y = Number.isFinite(g) ? g + PLAYER_HALF_EXTENTS[1] + 0.02 : cy - 0.7;
  const p = game.player;
  p.pos.set(cx, y, cz);
  p.vel.set(0, 0, 0);
  p.yaw = editor.camYaw;
  p.mounted = false;
  p.grounded = false;
  game.camYaw = editor.camYaw;
}
