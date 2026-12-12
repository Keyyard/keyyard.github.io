import { useSyncExternalStore } from "react";
import { useFrame } from "@react-three/fiber";
import { game, notifyHud } from "../core";

/** Own persistence key: `Settings` lives in core, which this module may not extend. */
const STORAGE_KEY = "playground.timeflow";

export interface TimeFlow {
  /** Day-night cycle frozen. */
  paused: boolean;
  /** 1 = normal (DAY_LENGTH_SEC), 4 = four times faster. */
  speed: 1 | 4;
}

export const TIME_PRESETS = {
  sunrise: 0.26,
  noon: 0.5,
  sunset: 0.74,
  midnight: 0,
} as const;
export type TimePreset = keyof typeof TIME_PRESETS;

let flow: TimeFlow = { paused: false, speed: 1 };
let snapshot: TimeFlow = flow;
const listeners = new Set<() => void>();
let loaded = false;
/** Value of game.timeOfDay at the end of our last frame; anything else moving it is an external write. */
let lastSeen = -1;

const wrap01 = (t: number) => ((t % 1) + 1) % 1;

/** Read the persisted flow settings (client only, idempotent). */
export function loadTimeFlow() {
  if (loaded || typeof localStorage === "undefined") return;
  loaded = true;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return;
    const p = JSON.parse(raw) as Partial<TimeFlow>;
    flow = { paused: !!p.paused, speed: p.speed === 4 ? 4 : 1 };
    snapshot = flow;
    listeners.forEach((l) => l());
  } catch {
    /* ignore */
  }
}

export function setTimeFlow(patch: Partial<TimeFlow>) {
  flow = { ...flow, ...patch };
  snapshot = flow;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(flow));
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

/** Jump the clock (0..1, 0 = midnight, 0.5 = noon). */
export function setTimeOfDay(t: number) {
  game.timeOfDay = wrap01(t);
  lastSeen = game.timeOfDay;
  notifyHud(true);
}

export function setTimePreset(p: TimePreset) {
  setTimeOfDay(TIME_PRESETS[p]);
}

export const getTimeFlow = () => snapshot;
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** Reactive view of the flow settings for the UI. */
export function useTimeFlow(): TimeFlow {
  return useSyncExternalStore(subscribe, getTimeFlow, getTimeFlow);
}

/** 12 hour clock text, e.g. "7:12 AM". */
export function formatClock12(t: number): string {
  const mins = Math.floor(wrap01(t) * 1440) % 1440;
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const h = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h}:${String(m).padStart(2, "0")} ${h24 < 12 ? "AM" : "PM"}`;
}

/**
 * Applies the pause / speed settings on top of the sim's own clock advance (GameLoop adds
 * dt / DAY_LENGTH_SEC per frame): the per-frame delta it produced is scaled by `speed`, or
 * thrown away while paused. Larger jumps (sliders, presets, debugging via window.__pg) pass
 * through untouched. Mount it after GameLoop.
 */
export function TimeController(): null {
  useFrame(() => {
    const cur = game.timeOfDay;
    if (lastSeen < 0) lastSeen = cur;
    let d = cur - lastSeen;
    if (d > 0.5) d -= 1;
    else if (d < -0.5) d += 1;
    // GameLoop's step is <= (1/20 s)/DAY_LENGTH_SEC = 0.0002; anything bigger was written on purpose.
    if (Math.abs(d) < 0.004 && (flow.paused || flow.speed !== 1)) {
      game.timeOfDay = wrap01(lastSeen + (flow.paused ? 0 : d * flow.speed));
    }
    lastSeen = game.timeOfDay;
  });
  return null;
}
