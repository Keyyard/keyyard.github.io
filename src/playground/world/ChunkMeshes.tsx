import { useEffect, useMemo } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { Fog, Group, Mesh, MeshLambertMaterial } from "three";
import type { BufferGeometry } from "three";
import type { Quality } from "../core";
import { meshChunk } from "./mesher";
import { BLOCKS } from "./blocks";

/**
 * Lambert + vertex colours, plus self-illumination for emissive blocks (lamps): the mesher writes
 * a per-vertex `blockId`, and blocks with `emissive > 0` add their colour as emitted light so
 * they glow at night instead of being darkened by the scene lighting.
 */
function addBlockGlow(mat: MeshLambertMaterial) {
  const glow = BLOCKS.filter((b) => (b.emissive ?? 0) > 0);
  if (!glow.length) return;
  const cond = glow.map((b) => `abs(blockId - ${b.id.toFixed(1)}) < 0.5 ? ${(b.emissive ?? 0).toFixed(3)} :`).join(" ");
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float blockId;\nvarying float vGlow;")
      .replace("#include <begin_vertex>", `#include <begin_vertex>\nvGlow = ${cond} 0.0;`);
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vGlow;")
      .replace("#include <emissivemap_fragment>", "#include <emissivemap_fragment>\ntotalEmissiveRadiance += vColor.rgb * vGlow * 2.2;");
  };
  mat.customProgramCacheKey = () => "block-glow";
}
import type { WorldData } from "./WorldData";

export interface ChunkMeshesProps {
  world: WorldData;
  quality?: Quality;
  /** Max chunk rebuilds per frame (default 4). */
  budget?: number;
  /** Chunks farther than this from the camera are not built until approached (default 260). */
  maxDistance?: number;
}

interface Entry {
  opaque?: Mesh;
  transparent?: Mesh;
}

const MAX_BUDGET = 64;

export function ChunkMeshes({ world, quality = "high", budget = 4, maxDistance = 260 }: ChunkMeshesProps) {
  const camera = useThree((s) => s.camera);
  const scene = useThree((s) => s.scene);

  const ctx = useMemo(() => {
    const group = new Group();
    group.name = "chunk-meshes";
    const opaqueMat = new MeshLambertMaterial({ vertexColors: true });
    addBlockGlow(opaqueMat);
    const transparentMat = new MeshLambertMaterial({ vertexColors: true, transparent: true, depthWrite: false });
    const entries = new Map<string, Entry>();
    return {
      group, opaqueMat, transparentMat, entries,
      pickKey: new Array<string>(MAX_BUDGET),
      pickDist: new Array<number>(MAX_BUDGET),
    };
  }, []);

  const place = (key: string, kind: "opaque" | "transparent", geo: BufferGeometry | null, entry: Entry) => {
    const old = entry[kind];
    if (old) {
      ctx.group.remove(old);
      old.geometry.dispose();
      entry[kind] = undefined;
    }
    if (!geo) return;
    const chunk = world.chunks.get(key)!;
    const mesh = new Mesh(geo, kind === "opaque" ? ctx.opaqueMat : ctx.transparentMat);
    mesh.position.set(chunk.cx * 16, chunk.cy * 16, chunk.cz * 16);
    mesh.matrixAutoUpdate = false;
    mesh.updateMatrix();
    mesh.castShadow = kind === "opaque" && quality === "high";
    mesh.receiveShadow = quality === "high";
    entry[kind] = mesh;
    ctx.group.add(mesh);
  };

  const removeEntry = (key: string) => {
    const e = ctx.entries.get(key);
    if (!e) return;
    for (const m of [e.opaque, e.transparent]) {
      if (m) {
        ctx.group.remove(m);
        m.geometry.dispose();
      }
    }
    ctx.entries.delete(key);
  };

  useEffect(() => {
    ctx.entries.forEach((_e, key) => removeEntry(key));
    world.markAllDirty();
    return () => {
      ctx.entries.forEach((_e, key) => removeEntry(key));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [world]);

  useEffect(() => {
    const high = quality === "high";
    ctx.entries.forEach((e) => {
      if (e.opaque) { e.opaque.castShadow = high; e.opaque.receiveShadow = high; }
      if (e.transparent) e.transparent.receiveShadow = high;
    });
  }, [quality, ctx]);

  useEffect(
    () => () => {
      ctx.opaqueMat.dispose();
      ctx.transparentMat.dispose();
    },
    [ctx],
  );

  // Distance LOD: a chunk whose nearest point is past the fog's far plane is pure fog colour,
  // so skip drawing it (fewer draw calls and shadow casters; nothing visible changes).
  const cull = useMemo(() => ({ frame: 0 }), []);
  useFrame(() => {
    if (++cull.frame % 6 !== 0) return;
    const fog = scene.fog;
    const far = fog instanceof Fog ? fog.far : maxDistance;
    const r = far + 14; // + chunk half-diagonal (8·√3 ≈ 13.9)
    const r2 = r * r;
    const cp = camera.position;
    ctx.entries.forEach((e, key) => {
      const chunk = world.chunks.get(key);
      if (!chunk) return;
      const dx = chunk.cx * 16 + 8 - cp.x, dy = chunk.cy * 16 + 8 - cp.y, dz = chunk.cz * 16 + 8 - cp.z;
      const vis = dx * dx + dy * dy + dz * dz <= r2;
      if (e.opaque) e.opaque.visible = vis;
      if (e.transparent) e.transparent.visible = vis;
    });
  });

  useFrame(() => {
    if (world.dirty.size === 0) return;
    const cp = camera.position;
    const k = Math.min(MAX_BUDGET, Math.max(1, budget));
    const maxD2 = maxDistance * maxDistance;
    const keys = ctx.pickKey;
    const dists = ctx.pickDist;
    let n = 0;
    for (const key of world.dirty) {
      const chunk = world.chunks.get(key);
      if (!chunk) {
        world.dirty.delete(key);
        removeEntry(key);
        continue;
      }
      const dx = chunk.cx * 16 + 8 - cp.x, dy = chunk.cy * 16 + 8 - cp.y, dz = chunk.cz * 16 + 8 - cp.z;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 > maxD2) continue;
      if (n === k && d2 >= dists[n - 1]) continue;
      let i = n < k ? n++ : k - 1;
      while (i > 0 && dists[i - 1] > d2) {
        dists[i] = dists[i - 1];
        keys[i] = keys[i - 1];
        i--;
      }
      dists[i] = d2;
      keys[i] = key;
    }
    for (let i = 0; i < n; i++) {
      const key = keys[i];
      world.dirty.delete(key);
      const chunk = world.chunks.get(key);
      if (!chunk) continue;
      const res = meshChunk(world, chunk);
      let entry = ctx.entries.get(key);
      if (!entry) {
        entry = {};
        ctx.entries.set(key, entry);
      }
      place(key, "opaque", res.opaque, entry);
      place(key, "transparent", res.transparent, entry);
      if (!entry.opaque && !entry.transparent) ctx.entries.delete(key);
    }
  });

  return <primitive object={ctx.group} />;
}
