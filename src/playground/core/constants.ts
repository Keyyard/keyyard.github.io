export const CHUNK = 16;
export const CHUNK_VOLUME = CHUNK * CHUNK * CHUNK;
/** Bedrock geometry units per block. */
export const MODEL_SCALE = 1 / 16;
export const GRAVITY = -28;
/** Seconds for one full day-night cycle. */
export const DAY_LENGTH_SEC = 240;
/** @deprecated the road is a loop now; use RoadPath.length from worldgen getRoadPath(). Kept as an approximate figure. */
export const ROAD_LENGTH = 1200;
export const CAREER_START_YEAR = 2018;
export const DEFAULT_SEED = 2018;

/** Loop circuit area. The road is a closed loop inside these bounds. */
export const WORLD_BOUNDS = {
  minX: -176,
  maxX: 176,
  minY: 0,
  maxY: 64,
  minZ: -96,
  maxZ: 560,
} as const;

/** Rider seat in bike local space (blocks), from the `rider_seat` bone pivot [0,13,1]. */
export const BIKE_SEAT_OFFSET: [number, number, number] = [0, 13 / 16, 1 / 16];
/** Bike collision half extents (blocks). Model is 18 wide, ~19 tall, 46.5 long in bedrock units. */
export const BIKE_HALF_EXTENTS: [number, number, number] = [0.55, 0.6, 1.45];
export const PLAYER_HALF_EXTENTS: [number, number, number] = [0.3, 0.9, 0.3];
export const PLAYER_HEIGHT = 1.8;

export const ASSET_BASE = "/playground";
export const WORLD_FILE_URL = `${ASSET_BASE}/world.json`;
export const BIKE_GEO_URL = `${ASSET_BASE}/exo_drifter.geo.json`;
export const BIKE_TEX_URL = `${ASSET_BASE}/exo_drifter.png`;
export const STEVE_GEO_URL = `${ASSET_BASE}/steve.geo.json`;
export const STEVE_TEX_URL = `${ASSET_BASE}/steve.png`;

export const LOCAL_STORAGE_WORLD_KEY = "playground.world";
export const LOCAL_STORAGE_SETTINGS_KEY = "playground.settings";
