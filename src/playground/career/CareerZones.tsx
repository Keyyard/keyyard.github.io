import { useEffect, useMemo, useRef } from "react";
import { useFrame } from "@react-three/fiber";
import {
  AdditiveBlending,
  BoxGeometry,
  CanvasTexture,
  CylinderGeometry,
  Group,
  LinearFilter,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  NearestFilter,
  PlaneGeometry,
  SRGBColorSpace,
} from "three";
import { game, type Marker } from "../core";
import { getExperience, tierColor } from "./careerMarkers";

interface ZoneRef {
  careerIndex: number | null;
  column: Mesh;
  cube: Mesh;
  baseY: number;
  phase: number;
}

function finishTexture(): CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 32;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = "#0D0D12";
  ctx.fillRect(0, 0, 128, 32);
  ctx.strokeStyle = "#F5C542";
  ctx.lineWidth = 4;
  ctx.strokeRect(0, 0, 128, 32);
  ctx.fillStyle = "#F5C542";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = "28px VT323, Jersey10, monospace";
  ctx.fillText("FINISH", 64, 17);
  const t = new CanvasTexture(c);
  t.magFilter = NearestFilter;
  t.minFilter = LinearFilter;
  t.generateMipmaps = false;
  t.colorSpace = SRGBColorSpace;
  return t;
}

/** Beacon column + floating cube per career_zone; finish banner for the checkpoint. */
export default function CareerZones({ markers }: { markers: Marker[] }) {
  const zonesRef = useRef<ZoneRef[]>([]);

  const { root, dispose } = useMemo(() => {
    const root = new Group();
    const colGeo = new CylinderGeometry(0.6, 0.6, 12, 12, 1, true);
    const cubeGeo = new BoxGeometry(0.6, 0.6, 0.6);
    const mats: (MeshBasicMaterial | MeshLambertMaterial)[] = [];
    const zones: ZoneRef[] = [];

    for (const m of markers) {
      if (m.kind === "career_zone") {
        const exp = getExperience(m.careerIndex);
        const color = tierColor(exp?.tier);
        const g = new Group();
        g.position.set(m.pos[0], m.pos[1], m.pos[2]);
        const colMat = new MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.18,
          depthWrite: false,
          blending: AdditiveBlending,
        });
        const cubeMat = new MeshLambertMaterial({ color, emissive: color, emissiveIntensity: 0.8 });
        mats.push(colMat, cubeMat);
        const column = new Mesh(colGeo, colMat);
        column.position.y = 6;
        column.renderOrder = 2;
        const cube = new Mesh(cubeGeo, cubeMat);
        cube.position.y = 3;
        g.add(column, cube);
        root.add(g);
        zones.push({ careerIndex: m.careerIndex ?? null, column, cube, baseY: 3, phase: zones.length });
      } else if (m.kind === "checkpoint") {
        const g = new Group();
        g.position.set(m.pos[0], m.pos[1], m.pos[2]);
        g.rotation.y = m.yaw ?? 0;
        const postGeo = new BoxGeometry(0.5, 7, 0.5);
        const postMat = new MeshLambertMaterial({ color: "#5C3D1E" });
        const boardGeo = new BoxGeometry(9, 1.8, 0.3);
        const boardMat = new MeshLambertMaterial({ color: "#0D0D12" });
        const tex = finishTexture();
        const faceGeo = new PlaneGeometry(9, 1.8);
        const faceMat = new MeshBasicMaterial({ map: tex ?? undefined });
        mats.push(postMat, boardMat, faceMat);
        for (const dx of [-4.5, 4.5]) {
          const p = new Mesh(postGeo, postMat);
          p.position.set(dx, 3.5, 0);
          g.add(p);
        }
        const b = new Mesh(boardGeo, boardMat);
        b.position.y = 6.2;
        g.add(b);
        const f = new Mesh(faceGeo, faceMat);
        f.position.set(0, 6.2, -0.16);
        f.rotation.y = Math.PI;
        g.add(f);
        const f2 = new Mesh(faceGeo, faceMat);
        f2.position.set(0, 6.2, 0.16);
        g.add(f2);
        root.add(g);
        const prevTex = tex;
        mats.push({ dispose: () => { postGeo.dispose(); boardGeo.dispose(); faceGeo.dispose(); prevTex?.dispose(); } } as unknown as MeshBasicMaterial);
      }
    }
    zonesRef.current = zones;
    const dispose = () => {
      colGeo.dispose();
      cubeGeo.dispose();
      mats.forEach((mt) => mt.dispose());
    };
    return { root, dispose };
  }, [markers]);

  useEffect(() => dispose, [dispose]);

  useFrame((state) => {
    const t = state.clock.elapsedTime;
    const active = game.activeCareer;
    for (const z of zonesRef.current) {
      const on = active != null && z.careerIndex === active;
      const pulse = on ? 1 + Math.sin(t * 6) * 0.25 : 1;
      z.cube.rotation.y = t * (on ? 2.4 : 1.1);
      z.cube.rotation.x = t * 0.6;
      z.cube.position.y = z.baseY + Math.sin(t * 2 + z.phase) * 0.25;
      z.cube.scale.setScalar(pulse * (on ? 1.3 : 1));
      (z.column.material as MeshBasicMaterial).opacity = on ? 0.3 + Math.sin(t * 6) * 0.08 : 0.18;
    }
  });

  return <primitive object={root} />;
}
