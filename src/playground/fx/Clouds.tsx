import { useEffect, useMemo } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { BoxGeometry, Color, InstancedMesh, MeshLambertMaterial, Object3D, Vector3 } from "three";
import { seededRandom } from "../core";
import { getSkyPalette } from "../env";

export interface CloudsProps {
  getTime: () => number;
  /** World position the cloud field stays centred on. */
  follow: () => Vector3;
}

const CLOUDS = 16;
const FIELD = 520; // tile size; clouds wrap around the follow point
const ALT = 96;
const DRIFT = 2.2; // m/s along +x
const WHITE = new Color("#ffffff");

interface Slab {
  ox: number; // offset inside the cloud
  oy: number;
  oz: number;
  sx: number;
  sy: number;
  sz: number;
  cloud: number;
}

/**
 * Minecraft-style flat voxel clouds: a handful of blocky slabs drifting slowly high up, one
 * instanced mesh (one draw call). Tinted by the sky: white by day, pink at dusk, dark blue-gray
 * at night. They sit beyond the fog range on purpose (fog is off) so they stay visible.
 */
export default function Clouds({ getTime, follow }: CloudsProps) {
  const scene = useThree((s) => s.scene);

  const ctx = useMemo(() => {
    const rnd = seededRandom(4242);
    const cloudBase: { x: number; z: number; y: number }[] = [];
    const slabs: Slab[] = [];
    for (let c = 0; c < CLOUDS; c++) {
      cloudBase.push({ x: rnd() * FIELD, z: rnd() * FIELD, y: ALT + rnd() * 18 });
      const w = 3 + Math.floor(rnd() * 4); // slabs wide
      const d = 2 + Math.floor(rnd() * 3);
      for (let i = 0; i < w; i++) {
        for (let j = 0; j < d; j++) {
          if (rnd() < 0.25 && w * d > 6) continue; // ragged edge
          slabs.push({
            ox: (i - w / 2) * 12 + (rnd() - 0.5) * 3,
            oy: rnd() < 0.2 ? 3 : 0,
            oz: (j - d / 2) * 12 + (rnd() - 0.5) * 3,
            sx: 12 + rnd() * 4,
            sy: 3 + (rnd() < 0.3 ? 1.5 : 0),
            sz: 12 + rnd() * 4,
            cloud: c,
          });
        }
      }
    }
    const mat = new MeshLambertMaterial({ color: "#ffffff", transparent: true, opacity: 0.92, fog: false });
    mat.emissive = new Color("#ffffff");
    mat.emissiveIntensity = 0.35;
    const mesh = new InstancedMesh(new BoxGeometry(1, 1, 1), mat, slabs.length);
    mesh.frustumCulled = false;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
    mesh.renderOrder = -5;
    return { mesh, mat, slabs, cloudBase, dummy: new Object3D(), tint: new Color() };
  }, []);

  useEffect(() => {
    scene.add(ctx.mesh);
    return () => {
      scene.remove(ctx.mesh);
      ctx.mesh.geometry.dispose();
      ctx.mat.dispose();
      ctx.mesh.dispose();
    };
  }, [scene, ctx]);

  useFrame((state) => {
    const p = getSkyPalette(getTime());
    const f = follow();
    const drift = state.clock.elapsedTime * DRIFT;
    const { slabs, cloudBase, dummy, mesh, mat, tint } = ctx;
    const half = FIELD / 2;
    // wrapped cloud centre per cloud, computed per slab (cheap: ~80 slabs)
    for (let i = 0; i < slabs.length; i++) {
      const s = slabs[i];
      const cb = cloudBase[s.cloud];
      let wx = cb.x + drift - f.x;
      let wz = cb.z - f.z;
      wx = ((((wx + half) % FIELD) + FIELD) % FIELD) - half;
      wz = ((((wz + half) % FIELD) + FIELD) % FIELD) - half;
      dummy.position.set(f.x + wx + s.ox, cb.y + s.oy, f.z + wz + s.oz);
      dummy.scale.set(s.sx, s.sy, s.sz);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
    // tint: mostly white, picking up the horizon colour; darker at night
    const day = Math.min(1, p.sunIntensity / 1.0);
    tint.copy(WHITE).lerp(p.horizon, 0.35 * (1 - Math.abs(day - 0.5) * 2 + 0.2));
    mat.color.copy(tint).multiplyScalar(0.45 + 0.55 * day);
    mat.emissive.copy(tint).multiplyScalar(0.2 + 0.55 * day);
  });

  return null;
}
