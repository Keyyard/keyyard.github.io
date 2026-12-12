import type { Vector3 } from "three";

export type Vec3 = [number, number, number];

/** 0 = air. Ids are stable; append only. */
export type BlockId = number;

/** Cardinal direction. "n" = -z, "s" = +z, "e" = +x, "w" = -x. */
export type Facing = "n" | "e" | "s" | "w";

/**
 * "cube": full block. "slope": a wedge that rises 1 block across the cell,
 * low edge opposite `facing`, high edge toward `facing`. Slopes are never
 * `opaque` and are walk/drive-able: horizontal collision ignores them, the
 * ground queries (groundHeight) return their fractional surface.
 */
export type BlockShape = "cube" | "slope";

export interface BlockDef {
  id: BlockId;
  name: string;
  /** Default "cube". */
  shape?: BlockShape;
  /** For shape "slope": the direction the surface rises toward. */
  facing?: Facing;
  /**
   * For shape "slope": surface height (0..1 of the cell) at the low edge and at the
   * high edge. Defaults 0 and 1 (a full 45° wedge). Partial slopes chain into gentle
   * ramps, e.g. 0→0.5 then 0.5→1 (two cells per block of rise), or quarters.
   */
  slopeLow?: number;
  slopeHigh?: number;
  /** Flat CSS hex colors per face group (current "CSS block" look). */
  colors: { top: string; side: string; bottom: string };
  /** Atlas keys for a future textured material. Unused for now. */
  texture?: { top: string; side: string; bottom: string };
  /** Participates in collision. */
  solid: boolean;
  /** Culls neighboring faces. */
  opaque: boolean;
  /** 0..1 glow. */
  emissive?: number;
  /** Alpha for water/glass style blocks. */
  transparent?: number;
}

/** 16*16*16 blocks, index = (y*16 + z)*16 + x. */
export interface ChunkData {
  cx: number;
  cy: number;
  cz: number;
  blocks: Uint8Array;
}

export type MarkerKind =
  | "player_spawn"
  | "bike_spawn"
  | "year_sign"
  | "career_zone"
  | "checkpoint";

export interface Marker {
  id: string;
  kind: MarkerKind;
  pos: Vec3;
  /** Radians. yaw 0 faces -z. */
  yaw?: number;
  /** Trigger radius for career_zone. */
  radius?: number;
  /** Display text (year for year_sign, name for checkpoint). */
  label?: string;
  /** Index into `experiences[]` for career_zone. */
  careerIndex?: number;
}

export interface WorldFile {
  version: 1;
  seed: number;
  /** Block names by id, so ids can be remapped if the registry changes. */
  palette: string[];
  /** key = "cx,cy,cz"; rle = [id, count, id, count, ...] over the 4096 cells. */
  chunks: { key: string; rle: number[] }[];
  markers: Marker[];
}

export interface InputState {
  /** -1..1 */
  throttle: number;
  /** -1..1, positive = turn right */
  steer: number;
  brake: boolean;
  handbrake: boolean;
  boost: boolean;
  jump: boolean;
  sprint: boolean;
  /** Edge-triggered: true for exactly one poll. */
  interact: boolean;
  /** Edge-triggered. */
  pause: boolean;
  /** Edge-triggered. */
  mute: boolean;
  /** Camera deltas this frame, already scaled (radians). */
  lookX: number;
  lookY: number;
}

export type GameMode = "loading" | "walk" | "ride" | "paused" | "editor";

export interface BikeState {
  pos: Vector3;
  vel: Vector3;
  /** Radians, 0 faces -z. */
  yaw: number;
  /** Visual lean, radians. */
  roll: number;
  pitch: number;
  /** Signed forward speed, m/s. */
  speed: number;
  drifting: boolean;
  /** Boost meter 0..1. */
  boost: number;
  boosting: boolean;
  grounded: boolean;
  airTime: number;
  /** -1..1 damped steering for the handlebar bone. */
  steerVisual: number;
  /** 0..1 damped throttle for flames/sound. */
  throttleVisual: number;
}

export interface PlayerState {
  pos: Vector3;
  vel: Vector3;
  yaw: number;
  /** Relative to body, radians. */
  headYaw: number;
  headPitch: number;
  grounded: boolean;
  /** Horizontal speed, m/s. */
  speed: number;
  mounted: boolean;
}

export type Quality = "low" | "high";
/** What the player picked. "auto" lets AutoQuality pick `quality` and the pixel ratio from frame times. */
export type QualityMode = "auto" | Quality;

export interface Settings {
  muted: boolean;
  /** Effective quality the renderer uses (set by AutoQuality when qualityMode is "auto"). */
  quality: Quality;
  qualityMode: QualityMode;
  showTouch: boolean;
}

/** Snapshot the React HUD reads (throttled). Plain data only. */
export interface HudSnapshot {
  mode: GameMode;
  speed: number;
  boost: number;
  boosting: boolean;
  drifting: boolean;
  airTime: number;
  timeOfDay: number;
  activeCareer: number | null;
  interactPrompt: string | null;
  loadingProgress: number;
  loadingLabel: string;
  settings: Settings;
}

/** One point on the road centerline. */
export interface RoadSample {
  x: number;
  z: number;
  /** Driving direction (one-way road), radians, yaw 0 faces -z. */
  yaw: number;
  /** Arc length from the start line, 0..length. */
  s: number;
}

/**
 * The road is a closed, one-way loop. Height is NOT part of the path: read it
 * from the world with groundHeight at (x, z). The path is fixed by code (not by
 * seed) so a loaded world.json and the generator always agree.
 */
export interface RoadPath {
  /** Total loop length in blocks. */
  length: number;
  /** Half width of the drivable asphalt in blocks (edge blocks lie just outside). */
  halfWidth: number;
  /** Point at arc length s (wrapped modulo length). Writes into `out` when given. */
  sample(s: number, out?: RoadSample): RoadSample;
  /** Closest centerline point to (x, z). Writes into `out` when given. */
  nearest(x: number, z: number, out?: RoadSample): RoadSample;
}
