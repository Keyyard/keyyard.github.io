import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef } from "react";
import * as THREE from "three";
import { STEVE_GEO_URL, STEVE_TEX_URL, clamp, damp, type PlayerState, type Vec3 } from "../core";
import { applyPose, resetPose, useBedrockModel, type Pose } from "../bedrock";

export type PlayerAnim = "idle" | "walk" | "ride";

export interface PlayerModelHandle {
  group: THREE.Group;
  ready: boolean;
  update(dt: number, p: PlayerState, anim: PlayerAnim, elapsed: number): void;
  /**
   * Parent the player to `parent` (e.g. BikeModelHandle.seatAnchor), or detach with null.
   * While attached, `localOffset` is where the HIPS sit in the parent's space (the model is
   * lowered internally so the pelvis, not the feet, lands there) and update() no longer
   * positions the group from p.pos / p.yaw.
   */
  attachTo(parent: THREE.Object3D | null, localOffset?: Vec3): void;
  readonly attached: boolean;
}

const HIP_HEIGHT = 12 / 16;
const D2R = Math.PI / 180;

interface Props {
  /** Added to y when positioned from p.pos (model origin = feet). */
  offsetY?: number;
}

/** Vanilla animation values (x flipped vs bone convention) -> applyPose input. */
const A = (x: number, y: number, z: number): Vec3 => [-x, y, z];

export const PlayerModel = forwardRef<PlayerModelHandle, Props>(function PlayerModel({ offsetY = 0 }, ref) {
  const { model } = useBedrockModel(STEVE_GEO_URL, STEVE_TEX_URL);
  const group = useMemo(() => new THREE.Group(), []);
  const inner = useMemo(() => new THREE.Group(), []);
  const home = useRef<THREE.Object3D | null>(null);
  const attached = useRef(false);
  const phase = useRef(0);
  const walkAmt = useRef(0);
  const poseRef = useRef<Pose>({});

  useEffect(() => {
    group.name = "player";
    group.add(inner);
    return () => {
      group.removeFromParent();
    };
  }, [group, inner]);

  useEffect(() => {
    if (!model) return;
    inner.add(model.root);
    return () => {
      inner.remove(model.root);
      resetPose(model.bones);
    };
  }, [model, inner]);

  useImperativeHandle(
    ref,
    () => ({
      group,
      get ready() {
        return !!model;
      },
      get attached() {
        return attached.current;
      },
      attachTo(parent, localOffset = [0, 0, 0]) {
        if (parent) {
          if (!attached.current) home.current = group.parent;
          parent.add(group);
          group.position.set(localOffset[0], localOffset[1], localOffset[2]);
          group.rotation.set(0, 0, 0);
          inner.position.y = -HIP_HEIGHT;
          attached.current = true;
        } else {
          if (attached.current) {
            group.removeFromParent();
            home.current?.add(group);
          }
          inner.position.y = 0;
          attached.current = false;
        }
      },
      update(dt, p, anim, elapsed) {
        if (!attached.current) {
          group.position.copy(p.pos);
          group.position.y += offsetY;
          group.rotation.set(0, p.yaw, 0);
        }
        if (!model) return;

        const walking = anim === "walk";
        phase.current += dt * p.speed * 2.2;
        walkAmt.current = damp(walkAmt.current, walking ? clamp(p.speed / 4.3, 0, 1) : 0, 12, dt);
        const swing = Math.sin(phase.current) * 35 * walkAmt.current;

        // p.headYaw is a three.js yaw (CCW from above); applyPose negates bedrock y rotations.
        const headYaw = -clamp(p.headYaw / D2R, -60, 60);
        const headPitch = clamp(p.headPitch / D2R, -45, 45);
        // three headPitch > 0 looks up; vanilla-anim x is flipped, so A() would flip back: set directly.
        const pose = poseRef.current;
        const head = { rot: [headPitch, headYaw, 0] as Vec3 };

        if (anim === "ride") {
          const lean = 8;
          pose.waist = { rot: A(lean, 0, 0) };
          pose.body = { pos: [0, 0, 0] };
          pose.head = { rot: [headPitch + lean, headYaw, 0] };
          pose.rightArm = { rot: A(-36, 0, 0) };
          pose.leftArm = { rot: A(-36, 0, 0) };
          // legs compensate for the waist lean
          pose.leftLeg = { rot: A(-81 - lean, -18, 0) };
          pose.rightLeg = { rot: A(-81 - lean, 18, 0) };
        } else {
          const idleArm = (Math.cos(elapsed * 1.8) * 2.865 + 2.865) * (1 - walkAmt.current);
          const breathe = Math.sin(elapsed * 1.5) * 0.12;
          pose.waist = { rot: [0, 0, 0] };
          pose.body = { pos: [0, breathe, 0] };
          pose.head = head;
          pose.rightArm = { rot: A(-swing, 0, idleArm) };
          pose.leftArm = { rot: A(swing, 0, -idleArm) };
          pose.rightLeg = { rot: A(swing * 1.4, 0, 0) };
          pose.leftLeg = { rot: A(-swing * 1.4, 0, 0) };
        }
        applyPose(model.bones, pose);
      },
    }),
    [model, group, inner, offsetY]
  );

  return <primitive object={group} />;
});
