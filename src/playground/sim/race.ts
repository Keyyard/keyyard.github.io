import type { RoadSample } from "../core";
import type { RoadIndex } from "./roadIndex";

export interface LapInfo {
  /** Completed laps since the last restart. */
  lap: number;
  /** Seconds; 0 until a lap is completed. */
  lastLapTime: number;
  /** Seconds; 0 until a lap is completed. */
  bestLapTime: number;
  /** Seconds on the lap in progress (0 before the bike was first ridden). */
  currentLapTime: number;
}

/** Wrong way: riding faster than this (m/s)... */
export const WRONG_WAY_MIN_SPEED = 5;
/** ...with velocity · road direction below this... */
export const WRONG_WAY_DOT = -0.5;
/** ...for longer than this (s). */
export const WRONG_WAY_SEC = 1.5;
/** Share of the loop that must be covered (the right way) before crossing s = 0 counts as a lap. */
export const LAP_MIN_COVER = 0.8;
/** Larger jumps in s between frames (respawn, nearest switching to another stretch) are ignored. */
const MAX_DS = 25;

const info: LapInfo = { lap: 0, lastLapTime: 0, bestLapTime: 0, currentLapTime: 0 };
const state = {
  started: false,
  lastS: NaN,
  covered: 0,
  wrongTime: 0,
  wrongWay: false,
};
const near: RoadSample = { x: 0, z: 0, yaw: 0, s: 0 };

/** True while the bike is being ridden the wrong way round the loop (see WRONG_WAY_*). */
export function getWrongWay(): boolean {
  return state.wrongWay;
}

/** Lap counter and times. Returns a shared object: copy it if you keep it. */
export function getLapInfo(): LapInfo {
  return info;
}

/** Clear laps and times (restart). */
export function resetRace() {
  info.lap = 0;
  info.lastLapTime = 0;
  info.bestLapTime = 0;
  info.currentLapTime = 0;
  state.started = false;
  state.lastS = NaN;
  state.covered = 0;
  state.wrongTime = 0;
  state.wrongWay = false;
}

/** Forget the last road position (after a teleport) without touching laps. */
export function resyncRace() {
  state.lastS = NaN;
}

/**
 * Advance lap / wrong-way tracking by one rendered frame. Call only while the
 * game is running; `riding` false pauses the wrong-way detector (lap clock
 * keeps running once started).
 */
export function updateRace(road: RoadIndex, x: number, z: number, vx: number, vz: number, riding: boolean, dt: number) {
  if (riding) state.started = true;
  if (!state.started) return;
  info.currentLapTime += dt;
  const L = road.path.length;
  road.path.nearest(x, z, near);
  const s = near.s;

  // wrong way
  const sp = Math.hypot(vx, vz);
  const dot = sp > 1e-3 ? (vx * -Math.sin(near.yaw) + vz * -Math.cos(near.yaw)) / sp : 0;
  if (riding && sp > WRONG_WAY_MIN_SPEED && dot < WRONG_WAY_DOT) state.wrongTime += dt;
  else state.wrongTime = 0;
  state.wrongWay = state.wrongTime > WRONG_WAY_SEC;

  // laps: integrate signed progress along s; a forward crossing of s = 0 after
  // covering most of the loop completes a lap
  if (!Number.isNaN(state.lastS)) {
    let ds = s - state.lastS;
    if (ds > L / 2) ds -= L;
    else if (ds < -L / 2) ds += L;
    if (Math.abs(ds) <= MAX_DS) {
      state.covered += ds;
      const crossedForward = ds > 0 && s < state.lastS; // wrapped L -> 0
      if (crossedForward) {
        if (state.covered >= LAP_MIN_COVER * L) {
          info.lap++;
          info.lastLapTime = info.currentLapTime;
          info.bestLapTime = info.bestLapTime > 0 ? Math.min(info.bestLapTime, info.currentLapTime) : info.currentLapTime;
        }
        // a lap (or a first crossing of the line) starts the clock at the line
        info.currentLapTime = 0;
        state.covered = 0;
      }
    }
  }
  state.lastS = s;
}
