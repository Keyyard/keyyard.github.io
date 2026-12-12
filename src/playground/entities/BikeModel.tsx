import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import * as THREE from "three";
import { BIKE_GEO_URL, BIKE_TEX_URL, clamp, type BikeState } from "../core";
import { applyPose, resetPose, useBedrockModel } from "../bedrock";

export const BIKE_SEAT_BONE = "rider_seat";

export interface BikeModelHandle {
  /** Outer group (positioned/rotated by update). */
  group: THREE.Group;
  /** Unscaled anchor at the rider seat; parent the player here (PlayerModel.attachTo). */
  seatAnchor: THREE.Object3D;
  ready: boolean;
  update(dt: number, s: BikeState, elapsed: number): void;
  /** World matrix of the seat anchor (fills `target` if given). */
  getSeatWorldMatrix(target?: THREE.Matrix4): THREE.Matrix4;
}

const FLAME_COLOR = new THREE.Color("#FF8A3D");
const EMITTER_COLOR = new THREE.Color("#4ECDC4");

interface Props {
  /** Added to the group's y after copying s.pos (model origin is the underside of the hover pods). */
  offsetY?: number;
}

export const BikeModel = forwardRef<BikeModelHandle, Props>(function BikeModel({ offsetY = 0 }, ref) {
  const { model } = useBedrockModel(BIKE_GEO_URL, BIKE_TEX_URL);
  const group = useMemo(() => new THREE.Group(), []);
  const seatAnchor = useMemo(() => new THREE.Object3D(), []);
  const parts = useRef<{
    flames: { bone: THREE.Object3D; mats: THREE.MeshLambertMaterial[] }[];
    emitters: THREE.MeshLambertMaterial[];
  } | null>(null);

  useEffect(() => {
    if (!model) return;
    group.name = "bike";
    group.add(model.root);
    group.add(seatAnchor);
    // Seat anchor from the rider_seat bone (unscaled, outer-group space).
    group.updateMatrixWorld(true);
    const seat = model.bones[BIKE_SEAT_BONE];
    if (seat) {
      const v = seat.getWorldPosition(new THREE.Vector3());
      group.worldToLocal(v);
      seatAnchor.position.copy(v);
    }
    // Material overrides so flames / emitters can glow independently.
    const flames: { bone: THREE.Object3D; mats: THREE.MeshLambertMaterial[] }[] = [];
    const emitters: THREE.MeshLambertMaterial[] = [];
    for (const name in model.bones) {
      const isFlame = name.startsWith("flame_");
      const isEmitter = name.endsWith("_emitter");
      if (!isFlame && !isEmitter) continue;
      const mats: THREE.MeshLambertMaterial[] = [];
      for (const mesh of model.meshesByBone[name]) {
        const m = model.material.clone();
        m.emissive = (isFlame ? FLAME_COLOR : EMITTER_COLOR).clone();
        m.emissiveIntensity = 0;
        mesh.material = m;
        mats.push(m);
      }
      if (isFlame) flames.push({ bone: model.bones[name], mats });
      else emitters.push(...mats);
    }
    parts.current = { flames, emitters };
    return () => {
      group.remove(model.root);
      group.remove(seatAnchor);
      parts.current?.flames.forEach((f) => f.mats.forEach((m) => m.dispose()));
      parts.current?.emitters.forEach((m) => m.dispose());
      parts.current = null;
      for (const name in model.meshesByBone) {
        for (const mesh of model.meshesByBone[name]) mesh.material = model.material;
      }
      resetPose(model.bones);
    };
  }, [model, group, seatAnchor]);

  useImperativeHandle(
    ref,
    () => ({
      group,
      seatAnchor,
      get ready() {
        return !!model;
      },
      update(dt: number, s: BikeState, elapsed: number) {
        group.position.copy(s.pos);
        group.position.y += offsetY;
        group.rotation.set(s.pitch, s.yaw, s.roll, "YXZ");
        if (!model) return;
        const idle = 1 - clamp(Math.abs(s.speed) / 6, 0, 1);
        const bob = Math.sin(elapsed * 6) * 0.35 + Math.sin(elapsed * 2.3) * 0.25 * idle;
        applyPose(model.bones, {
          steering: { rot: [0, s.steerVisual * 25, 0] },
          hover: { pos: [0, bob, 0] },
        });
        const p = parts.current;
        if (!p) return;
        const thr = clamp(s.throttleVisual, 0, 1);
        const glow = 0.3 + thr * 0.7 + (s.boosting ? 1 : 0);
        const flick = 1 + Math.sin(elapsed * 55) * 0.08 + Math.sin(elapsed * 83) * 0.05;
        const sz = (0.25 + thr * 0.75 + (s.boosting ? 0.9 : 0)) * flick;
        for (const f of p.flames) {
          f.bone.scale.set(1, 1, sz);
          for (const m of f.mats) m.emissiveIntensity = glow * flick;
        }
        const pulse = 0.5 + 0.5 * Math.sin(elapsed * 4);
        const em = 0.5 + pulse * 0.6 + thr * 0.5 + (s.grounded ? 0 : 0.3);
        for (const m of p.emitters) m.emissiveIntensity = em;
        void dt;
      },
      getSeatWorldMatrix(target = new THREE.Matrix4()) {
        seatAnchor.updateWorldMatrix(true, false);
        return target.copy(seatAnchor.matrixWorld);
      },
    }),
    [model, group, seatAnchor, offsetY]
  );

  return <primitive object={group} />;
});
