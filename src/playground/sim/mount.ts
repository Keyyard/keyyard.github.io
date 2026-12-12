import { BIKE_HALF_EXTENTS, PLAYER_HALF_EXTENTS, setMode, type BikeState, type GameMode, type PlayerState } from "../core";
import type { BikeModelHandle, PlayerModelHandle } from "../entities";
import { groundHeight, raycastVoxel, type WorldData } from "../world";
import { boxFree } from "./collide";
import { playerRestY } from "./walkPhysics";

/** Max distance (blocks, centre to centre) from which the player can mount. */
export const MOUNT_RANGE = 2.2;

export const PROMPT_RIDE = "[E] Ride";
export const PROMPT_GET_OFF = "[E] Get off";
export const PROMPT_RIDE_TOUCH = "RIDE";
export const PROMPT_GET_OFF_TOUCH = "GET OFF";

export function canMount(player: PlayerState, bike: BikeState): boolean {
  if (player.mounted) return false;
  const dx = player.pos.x - bike.pos.x;
  const dy = player.pos.y - bike.pos.y;
  const dz = player.pos.z - bike.pos.z;
  return dx * dx + dy * dy + dz * dz <= MOUNT_RANGE * MOUNT_RANGE;
}

/** HUD prompt for the current state (null = no prompt). Returns shared string constants. */
export function interactPromptFor(mode: GameMode, nearBike: boolean, touch: boolean): string | null {
  if (mode === "ride") return touch ? PROMPT_GET_OFF_TOUCH : PROMPT_GET_OFF;
  if (mode === "walk" && nearBike) return touch ? PROMPT_RIDE_TOUCH : PROMPT_RIDE;
  return null;
}

/** Keep the (logical) rider on the seat: position, velocity and facing follow the bike. */
export function syncRiderToBike(player: PlayerState, bike: BikeState) {
  player.pos.set(bike.pos.x, bike.pos.y + BIKE_HALF_EXTENTS[1], bike.pos.z);
  player.vel.copy(bike.vel);
  player.yaw = bike.yaw;
  player.speed = Math.abs(bike.speed);
  player.grounded = bike.grounded;
}

/** Seat the player on the bike and switch to ride mode. */
export function mount(
  player: PlayerState,
  bike: BikeState,
  bikeModel?: BikeModelHandle | null,
  playerModel?: PlayerModelHandle | null,
) {
  player.mounted = true;
  syncRiderToBike(player, bike);
  player.headYaw = 0;
  player.headPitch = 0;
  if (bikeModel && playerModel) playerModel.attachTo(bikeModel.seatAnchor, [0, 0, 0]);
  setMode("ride");
}

// Candidate dismount spots in bike-local (right, forward) blocks: left side
// first, then right, behind, front, the diagonals, then rings 2 and 3 blocks
// out (starting on the left and alternating around to the right).
const SPOTS: readonly [number, number][] = (() => {
  const out: [number, number][] = [
    [-1.3, 0],
    [1.3, 0],
    [0, -2.3],
    [0, 2.3],
    [-1.3, -1.6],
    [1.3, -1.6],
    [-1.3, 1.6],
    [1.3, 1.6],
  ];
  for (const r of [2, 3]) {
    for (let k = 0; k < 12; k++) {
      const ang = Math.PI + (k % 2 === 0 ? 1 : -1) * Math.ceil(k / 2) * (Math.PI / 6);
      out.push([Math.cos(ang) * r, Math.sin(ang) * (r + 1)]);
    }
  }
  return out;
})();

const ray = { x: 0, y: 0, z: 0 };
const dir = { x: 0, y: 0, z: 0 };

/** No solid block on the straight line from the bike to a candidate spot. */
function clearPath(world: WorldData, x0: number, y0: number, z0: number, x1: number, y1: number, z1: number) {
  dir.x = x1 - x0;
  dir.y = y1 - y0;
  dir.z = z1 - z0;
  const len = Math.hypot(dir.x, dir.y, dir.z);
  if (len < 1e-3) return true;
  ray.x = x0;
  ray.y = y0;
  ray.z = z0;
  return raycastVoxel(world, ray, dir, len) === null;
}

function place(player: PlayerState, bike: BikeState, x: number, y: number, z: number, playerModel?: PlayerModelHandle | null) {
  player.mounted = false;
  player.pos.set(x, y, z);
  player.vel.set(bike.vel.x * 0.3, 0, bike.vel.z * 0.3);
  player.yaw = bike.yaw;
  player.headYaw = 0;
  player.headPitch = 0;
  player.grounded = false;
  playerModel?.attachTo(null);
  setMode("walk");
  return true;
}

/**
 * Put the player beside the bike and switch to walk mode. Tries a ring of
 * spots (left, right, behind, front, diagonals, then 2 and 3 blocks out; each
 * pass again one block higher) on free ground with a clear line from the bike,
 * then the bike's own footprint, and as a last resort on top of the bike
 * (bike centre + 1.2) from where the player drops to the ground. Always
 * succeeds, so the player is never left stuck riding; returns true.
 */
export function dismount(
  world: WorldData,
  player: PlayerState,
  bike: BikeState,
  bikeModel?: BikeModelHandle | null,
  playerModel?: PlayerModelHandle | null,
): boolean {
  void bikeModel;
  const s = Math.sin(bike.yaw), c = Math.cos(bike.yaw);
  const fx = -s, fz = -c, rx = c, rz = -s;
  const bx = bike.pos.x, by = bike.pos.y, bz = bike.pos.z;
  const eyeY = by + 0.3;
  for (let up = 0; up <= 1; up++) {
    for (const [lr, lf] of SPOTS) {
      const x = bx + rx * lr + fx * lf;
      const z = bz + rz * lr + fz * lf;
      const g = groundHeight(world, x, z, by + 1.5 + up, 6 + up);
      if (g === -Infinity) continue;
      const y = playerRestY(g);
      if (Math.abs(y - by) > 3 + up) continue;
      if (!boxFree(world, x, y, z, PLAYER_HALF_EXTENTS)) continue;
      if (!clearPath(world, bx, eyeY, bz, x, Math.max(y, eyeY), z)) continue;
      return place(player, bike, x, y, z, playerModel);
    }
  }
  // the bike's own spot: stand where the bike hovers
  const g = groundHeight(world, bx, bz, by + 0.5, 6);
  if (g !== -Infinity) {
    const y = playerRestY(g);
    if (boxFree(world, bx, y, bz, PLAYER_HALF_EXTENTS)) return place(player, bike, bx, y, bz, playerModel);
  }
  // last resort: on top of the bike; the player falls onto whatever is below
  return place(player, bike, bx, by + 1.2, bz, playerModel);
}
