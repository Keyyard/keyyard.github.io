// Module-level editor state shared by EditorScene (R3F) and EditorPanel (DOM).
// Mutable object + subscribe, same idea as core/store.ts.
import { useSyncExternalStore } from "react";
import type { MarkerKind, Vec3 } from "../core";
import { EditHistory } from "./editorOps";

export type ToolId = "place" | "remove" | "paint" | "box" | "line" | "prefab" | "marker" | "pick";

export const TOOLS: { id: ToolId; label: string; key: string }[] = [
  { id: "place", label: "Place", key: "1" },
  { id: "remove", label: "Remove", key: "2" },
  { id: "paint", label: "Paint", key: "3" },
  { id: "box", label: "Box fill", key: "4" },
  { id: "line", label: "Line", key: "5" },
  { id: "prefab", label: "Prefab", key: "6" },
  { id: "marker", label: "Marker", key: "7" },
  { id: "pick", label: "Pick", key: "8" },
];

export const MARKER_KINDS: MarkerKind[] = [
  "player_spawn",
  "bike_spawn",
  "year_sign",
  "career_zone",
  "checkpoint",
];

export const MARKER_COLORS: Record<MarkerKind, string> = {
  player_spawn: "#78B04A",
  bike_spawn: "#4ECDC4",
  year_sign: "#F5C542",
  career_zone: "#E8743B",
  checkpoint: "#F0EAD6",
};

export interface EditorState {
  /** Bumped on every emit(); the React snapshot. */
  version: number;
  tool: ToolId;
  /** Selected block id (never 0). */
  blockId: number;
  brush: number;
  /** Prefab rotation, quarter turns 0..3. */
  rot: number;
  prefab: string;
  markerKind: MarkerKind;
  selectedMarker: string | null;
  /** Fly speed, blocks per second. */
  speed: number;
  seed: number;
  status: string;
  canUndo: boolean;
  canRedo: boolean;
  /** First corner for box/line tools. */
  pendingCorner: Vec3 | null;
  /** Target cell under the mouse. */
  cursor: Vec3 | null;
  camPos: Vec3;
  camYaw: number;
}

export const editor: EditorState = {
  version: 0,
  tool: "place",
  blockId: 1,
  brush: 1,
  rot: 0,
  prefab: "house",
  markerKind: "career_zone",
  selectedMarker: null,
  speed: 14,
  seed: 2018,
  status: "",
  canUndo: false,
  canRedo: false,
  pendingCorner: null,
  cursor: null,
  camPos: [0, 0, 0],
  camYaw: 0,
};

/** Shared undo history for the live world. */
export const history = new EditHistory();

type Listener = () => void;
const listeners = new Set<Listener>();

export function emit() {
  editor.version++;
  editor.canUndo = history.canUndo;
  editor.canRedo = history.canRedo;
  listeners.forEach((l) => l());
}

history.onChange = emit;

export function subscribe(l: Listener) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export const getVersion = () => editor.version;

export function setEditor(patch: Partial<EditorState>) {
  Object.assign(editor, patch);
  emit();
}

export function setStatus(status: string) {
  setEditor({ status });
}

/** Call when the editor mounts: drops transient state, keeps tool preferences. */
export function resetTransient() {
  editor.pendingCorner = null;
  editor.cursor = null;
  editor.selectedMarker = null;
  editor.status = "";
  history.clear();
}

/** React hook: re-renders on every emit(); returns the live mutable state. */
export function useEditorState(): EditorState {
  useSyncExternalStore(subscribe, getVersion, getVersion);
  return editor;
}
