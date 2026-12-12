import type * as THREE from "three";
import type { Vec3 } from "../core";
import type { BoneRest } from "./loadBedrockGeometry";

export interface BonePose {
  /** Degrees, Bedrock convention. Added to the bone's rest rotation. */
  rot?: Vec3;
  /** Bedrock units (1/16 block), Bedrock axes. Added to the bone's rest position. */
  pos?: Vec3;
}
export type Pose = Record<string, BonePose>;

const DEG = Math.PI / 180;

/**
 * Absolute pose: each listed bone is set to rest + pose (never cumulative).
 * Bones not listed are left untouched; use resetPose to restore rest.
 * rot -> (rx, -ry, -rz) radians; pos -> (-x, y, z). Bone positions live under the
 * model root's 1/16 scale, so pos stays in Bedrock units (no extra /16).
 */
export function applyPose(bones: Record<string, THREE.Object3D>, pose: Pose): void {
  for (const name in pose) {
    const b = bones[name];
    if (!b) continue;
    const rest = b.userData.rest as BoneRest | undefined;
    const p = pose[name];
    const r = p.rot;
    const t = p.pos;
    if (rest) {
      b.rotation.set(
        rest.rot.x + (r ? r[0] * DEG : 0),
        rest.rot.y - (r ? r[1] * DEG : 0),
        rest.rot.z - (r ? r[2] * DEG : 0)
      );
      b.position.set(
        rest.pos.x - (t ? t[0] : 0),
        rest.pos.y + (t ? t[1] : 0),
        rest.pos.z + (t ? t[2] : 0)
      );
    }
  }
}

export function resetPose(bones: Record<string, THREE.Object3D>): void {
  for (const name in bones) {
    const b = bones[name];
    const rest = b.userData.rest as BoneRest | undefined;
    if (!rest) continue;
    b.position.copy(rest.pos);
    b.rotation.copy(rest.rot);
    b.scale.set(1, 1, 1);
  }
}
