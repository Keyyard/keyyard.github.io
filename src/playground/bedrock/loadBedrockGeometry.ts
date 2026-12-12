import * as THREE from "three";
import { MODEL_SCALE } from "../core";

type N3 = [number, number, number];

interface GeoCube {
  origin: N3;
  size: N3;
  uv?: [number, number] | Record<string, unknown>;
  inflate?: number;
  mirror?: boolean;
  rotation?: N3;
  pivot?: N3;
}

interface GeoBone {
  name: string;
  parent?: string;
  pivot?: N3;
  rotation?: N3;
  mirror?: boolean;
  cubes?: GeoCube[];
}

interface GeoFile {
  format_version?: string;
  "minecraft:geometry": {
    description: { texture_width?: number; texture_height?: number };
    bones?: GeoBone[];
  }[];
}

export interface BoneRest {
  pos: THREE.Vector3;
  rot: THREE.Euler;
}

export interface BedrockModel {
  /** Scaled by MODEL_SCALE (1/16). Bone positions inside are in Bedrock units. */
  root: THREE.Group;
  bones: Record<string, THREE.Object3D>;
  /** Cube meshes grouped by owning bone (for per-bone material overrides). */
  meshesByBone: Record<string, THREE.Mesh[]>;
  texture: THREE.Texture;
  material: THREE.MeshLambertMaterial;
  dispose(): void;
}

const DEG = Math.PI / 180;

interface FaceDef {
  /** Corner at (u0, v0) in Bedrock coords, as offsets from box min, 0 = min, 1 = max per axis. */
  origin: N3;
  /** u / v directions: [axis, sign, which size (0=w,1=h,2=d)]. */
  u: [number, number, number];
  v: [number, number, number];
  /** Bedrock outward normal. */
  n: N3;
  /** UV region origin as [du, dv, dw-axes]; computed in builder. */
  region: "north" | "south" | "xmin" | "xmax" | "top" | "bottom";
}

// Physically consistent box UV after the x flip: on every face u grows toward the viewer's right.
const FACES: FaceDef[] = [
  { region: "north", origin: [0, 1, 0], u: [0, 1, 0], v: [1, -1, 1], n: [0, 0, -1] },
  { region: "south", origin: [1, 1, 1], u: [0, -1, 0], v: [1, -1, 1], n: [0, 0, 1] },
  { region: "xmin", origin: [0, 1, 1], u: [2, -1, 2], v: [1, -1, 1], n: [-1, 0, 0] },
  { region: "xmax", origin: [1, 1, 0], u: [2, 1, 2], v: [1, -1, 1], n: [1, 0, 0] },
  { region: "top", origin: [0, 1, 1], u: [0, 1, 0], v: [2, -1, 2], n: [0, 1, 0] },
  { region: "bottom", origin: [0, 0, 0], u: [0, 1, 0], v: [2, 1, 2], n: [0, -1, 0] },
];

const tmpA = new THREE.Vector3();
const tmpB = new THREE.Vector3();
const tmpC = new THREE.Vector3();

function buildCubeGeometry(
  cube: GeoCube,
  ref: N3,
  mirror: boolean,
  texW: number,
  texH: number
): THREE.BufferGeometry {
  const [ox, oy, oz] = cube.origin;
  const [w, h, d] = cube.size;
  const inf = cube.inflate ?? 0;
  const min: N3 = [ox - inf, oy - inf, oz - inf];
  const len: N3 = [w + inf * 2, h + inf * 2, d + inf * 2];
  const uvArr = Array.isArray(cube.uv) ? cube.uv : [0, 0];
  const u = uvArr[0];
  const v = uvArr[1];

  const pos: number[] = [];
  const nor: number[] = [];
  const uvs: number[] = [];
  const idx: number[] = [];

  for (const f of FACES) {
    let u0 = 0;
    let v0 = 0;
    let du = 0;
    let dv = 0;
    switch (f.region) {
      case "north":
        u0 = u + d; v0 = v + d; du = w; dv = h; break;
      case "south":
        u0 = u + 2 * d + w; v0 = v + d; du = w; dv = h; break;
      case "xmin":
        u0 = mirror ? u + d + w : u; v0 = v + d; du = d; dv = h; break;
      case "xmax":
        u0 = mirror ? u : u + d + w; v0 = v + d; du = d; dv = h; break;
      case "top":
        u0 = u + d; v0 = v; du = w; dv = d; break;
      case "bottom":
        u0 = u + d + w; v0 = v; du = w; dv = d; break;
    }
    const base = pos.length / 3;
    const o: N3 = [
      min[0] + f.origin[0] * len[0],
      min[1] + f.origin[1] * len[1],
      min[2] + f.origin[2] * len[2],
    ];
    const uAxis = f.u[0];
    const vAxis = f.v[0];
    const uLen = len[uAxis] * f.u[1];
    const vLen = len[vAxis] * f.v[1];
    // Corners: (0,0) (1,0) (1,1) (0,1) in (i,j)
    for (let k = 0; k < 4; k++) {
      const i = k === 1 || k === 2 ? 1 : 0;
      const j = k >= 2 ? 1 : 0;
      const p: N3 = [o[0], o[1], o[2]];
      p[uAxis] += uLen * i;
      p[vAxis] += vLen * j;
      // Bedrock -> three: negate x; relative to the reference pivot.
      pos.push(-(p[0] - ref[0]), p[1] - ref[1], p[2] - ref[2]);
      nor.push(-f.n[0], f.n[1], f.n[2]);
      const ui = mirror ? 1 - i : i;
      uvs.push((u0 + ui * du) / texW, (v0 + j * dv) / texH);
    }
    // Pick winding so the geometric normal matches the outward normal (handles the x flip).
    tmpA.set(pos[base * 3 + 3] - pos[base * 3], pos[base * 3 + 4] - pos[base * 3 + 1], pos[base * 3 + 5] - pos[base * 3 + 2]);
    tmpB.set(pos[base * 3 + 9] - pos[base * 3], pos[base * 3 + 10] - pos[base * 3 + 1], pos[base * 3 + 11] - pos[base * 3 + 2]);
    tmpC.crossVectors(tmpA, tmpB);
    const dot = tmpC.x * -f.n[0] + tmpC.y * f.n[1] + tmpC.z * f.n[2];
    if (dot >= 0) idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    else idx.push(base, base + 2, base + 1, base, base + 3, base + 2);
  }

  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute("normal", new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return g;
}

/** Bedrock rotation degrees -> three Euler (rx, -ry, -rz), order ZYX. */
function setBedrockEuler(e: THREE.Euler, r: N3) {
  e.set(r[0] * DEG, -r[1] * DEG, -r[2] * DEG, "ZYX");
}

/** Pure builder (no IO) so it can be reused with a preloaded texture. */
export function buildBedrockModel(geoJson: unknown, texture: THREE.Texture): BedrockModel {
  const geo = (geoJson as GeoFile)["minecraft:geometry"]?.[0];
  if (!geo) throw new Error("bedrock: missing minecraft:geometry[0]");
  const texW = geo.description.texture_width ?? 64;
  const texH = geo.description.texture_height ?? 64;
  const bonesDef = geo.bones ?? [];

  const material = new THREE.MeshLambertMaterial({
    map: texture,
    alphaTest: 0.5,
    side: THREE.FrontSide,
    transparent: false,
  });

  const root = new THREE.Group();
  root.name = "bedrock_root";
  root.scale.setScalar(MODEL_SCALE);

  const bones: Record<string, THREE.Object3D> = {};
  const meshesByBone: Record<string, THREE.Mesh[]> = {};
  const defs: Record<string, GeoBone> = {};
  const geometries: THREE.BufferGeometry[] = [];

  for (const b of bonesDef) {
    const g = new THREE.Group();
    g.name = b.name;
    bones[b.name] = g;
    defs[b.name] = b;
    meshesByBone[b.name] = [];
  }

  for (const b of bonesDef) {
    const g = bones[b.name];
    const pv = b.pivot ?? [0, 0, 0];
    const parentDef = b.parent ? defs[b.parent] : undefined;
    const ppv = parentDef?.pivot ?? [0, 0, 0];
    g.position.set(-(pv[0] - ppv[0]), pv[1] - ppv[1], pv[2] - ppv[2]);
    if (b.rotation) setBedrockEuler(g.rotation, b.rotation);
    else g.rotation.order = "ZYX";
    g.userData.rest = { pos: g.position.clone(), rot: g.rotation.clone() } as BoneRest;
    (b.parent && bones[b.parent] ? bones[b.parent] : root).add(g);

    (b.cubes ?? []).forEach((cube, ci) => {
      const mirror = cube.mirror ?? b.mirror ?? false;
      const rotated = !!cube.rotation && !!cube.pivot;
      const ref: N3 = rotated ? (cube.pivot as N3) : pv;
      const geom = buildCubeGeometry(cube, ref, mirror, texW, texH);
      geometries.push(geom);
      const mesh = new THREE.Mesh(geom, material);
      mesh.name = `${b.name}#${ci}`;
      mesh.castShadow = true;
      meshesByBone[b.name].push(mesh);
      if (rotated) {
        const wrap = new THREE.Group();
        wrap.name = `${b.name}#${ci}_pivot`;
        const cp = cube.pivot as N3;
        wrap.position.set(-(cp[0] - pv[0]), cp[1] - pv[1], cp[2] - pv[2]);
        setBedrockEuler(wrap.rotation, cube.rotation as N3);
        wrap.add(mesh);
        g.add(wrap);
      } else {
        g.add(mesh);
      }
    });
  }

  return {
    root,
    bones,
    meshesByBone,
    texture,
    material,
    dispose() {
      geometries.forEach((g) => g.dispose());
      material.dispose();
      texture.dispose();
    },
  };
}

function loadTexture(url: string): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    new THREE.TextureLoader().load(
      url,
      (t) => {
        t.flipY = false;
        t.magFilter = THREE.NearestFilter;
        t.minFilter = THREE.NearestFilter;
        t.generateMipmaps = false;
        t.colorSpace = THREE.SRGBColorSpace;
        t.needsUpdate = true;
        resolve(t);
      },
      undefined,
      (e) => reject(e instanceof Error ? e : new Error(`texture failed: ${url}`))
    );
  });
}

export async function loadBedrockGeometry(url: string, textureUrl: string): Promise<BedrockModel> {
  const [res, texture] = await Promise.all([fetch(url), loadTexture(textureUrl)]);
  if (!res.ok) throw new Error(`geo failed (${res.status}): ${url}`);
  const json: unknown = await res.json();
  return buildBedrockModel(json, texture);
}
