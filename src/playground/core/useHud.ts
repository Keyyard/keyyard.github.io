import { useSyncExternalStore } from "react";
import { getHudSnapshot, subscribeHud } from "./store";
import type { HudSnapshot } from "./types";

const serverSnapshot = getHudSnapshot();

/** Throttled (~10 Hz) read of game state for React overlays. */
export function useHud(): HudSnapshot {
  return useSyncExternalStore(subscribeHud, getHudSnapshot, () => serverSnapshot);
}
