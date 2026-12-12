import { Vector3 } from "three";
import type {
  BikeState,
  GameMode,
  HudSnapshot,
  InputState,
  Marker,
  PlayerState,
  Settings,
} from "./types";
import { LOCAL_STORAGE_SETTINGS_KEY } from "./constants";

export const emptyInput = (): InputState => ({
  throttle: 0,
  steer: 0,
  brake: false,
  handbrake: false,
  boost: false,
  jump: false,
  sprint: false,
  interact: false,
  pause: false,
  mute: false,
  lookX: 0,
  lookY: 0,
});

export const initialBikeState = (): BikeState => ({
  pos: new Vector3(0, 14, 8),
  vel: new Vector3(),
  yaw: Math.PI,
  roll: 0,
  pitch: 0,
  speed: 0,
  drifting: false,
  boost: 1,
  boosting: false,
  grounded: false,
  airTime: 0,
  steerVisual: 0,
  throttleVisual: 0,
});

export const initialPlayerState = (): PlayerState => ({
  pos: new Vector3(3, 14, 4),
  vel: new Vector3(),
  yaw: Math.PI,
  headYaw: 0,
  headPitch: 0,
  grounded: false,
  speed: 0,
  mounted: false,
});

const defaultSettings = (): Settings => ({
  muted: false,
  quality: "high",
  qualityMode: "auto",
  showTouch: typeof navigator !== "undefined" && navigator.maxTouchPoints > 0,
});

export function loadSettings(): Settings {
  const d = defaultSettings();
  if (typeof localStorage === "undefined") return d;
  try {
    const raw = localStorage.getItem(LOCAL_STORAGE_SETTINGS_KEY);
    return raw ? { ...d, ...(JSON.parse(raw) as Partial<Settings>) } : d;
  } catch {
    return d;
  }
}

export function saveSettings(s: Settings) {
  try {
    localStorage.setItem(LOCAL_STORAGE_SETTINGS_KEY, JSON.stringify(s));
  } catch {
    /* ignore */
  }
}

/**
 * Mutable game state shared by the simulation (written in useFrame) and the
 * React overlays (read through `useHud`). Objects are mutated in place; React
 * never re-renders per frame.
 */
export interface GameStore {
  mode: GameMode;
  /** Mode to return to after pause. */
  resumeMode: GameMode;
  input: InputState;
  bike: BikeState;
  player: PlayerState;
  /** 0..1, 0 = midnight, 0.25 = sunrise, 0.5 = noon. */
  timeOfDay: number;
  /** Seconds since the game started (unpaused). */
  elapsed: number;
  markers: Marker[];
  activeCareer: number | null;
  interactPrompt: string | null;
  loadingProgress: number;
  loadingLabel: string;
  settings: Settings;
  /** Camera yaw/pitch owned by the camera rig; walk physics reads camYaw. */
  camYaw: number;
  camPitch: number;
}

export const game: GameStore = {
  mode: "loading",
  resumeMode: "walk",
  input: emptyInput(),
  bike: initialBikeState(),
  player: initialPlayerState(),
  timeOfDay: 0.3,
  elapsed: 0,
  markers: [],
  activeCareer: null,
  interactPrompt: null,
  loadingProgress: 0,
  loadingLabel: "LOADING WORLD...",
  settings: defaultSettings(),
  camYaw: Math.PI,
  camPitch: 0.35,
};

// ─── HUD bridge ────────────────────────────────────────────────
type Listener = () => void;
const listeners = new Set<Listener>();
let snapshot: HudSnapshot = makeSnapshot();
let lastNotify = 0;
let dirty = false;

function makeSnapshot(): HudSnapshot {
  return {
    mode: game.mode,
    speed: game.bike.speed,
    boost: game.bike.boost,
    boosting: game.bike.boosting,
    drifting: game.bike.drifting,
    airTime: game.bike.airTime,
    timeOfDay: game.timeOfDay,
    activeCareer: game.activeCareer,
    interactPrompt: game.interactPrompt,
    loadingProgress: game.loadingProgress,
    loadingLabel: game.loadingLabel,
    settings: { ...game.settings },
  };
}

/** Mark the HUD dirty; publishes at most ~10 Hz unless `force`. */
export function notifyHud(force = false) {
  dirty = true;
  const now = typeof performance !== "undefined" ? performance.now() : Date.now();
  if (!force && now - lastNotify < 100) return;
  lastNotify = now;
  dirty = false;
  snapshot = makeSnapshot();
  listeners.forEach((l) => l());
}

export function subscribeHud(l: Listener) {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
}

export const getHudSnapshot = () => snapshot;
export const hudIsDirty = () => dirty;

export function setMode(mode: GameMode) {
  if (game.mode === mode) return;
  if (mode === "paused" && game.mode !== "paused") game.resumeMode = game.mode;
  game.mode = mode;
  notifyHud(true);
}

export function updateSettings(patch: Partial<Settings>) {
  Object.assign(game.settings, patch);
  saveSettings(game.settings);
  notifyHud(true);
}
