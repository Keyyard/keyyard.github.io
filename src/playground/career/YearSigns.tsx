import { useEffect, useMemo } from "react";
import {
  BoxGeometry,
  CanvasTexture,
  Group,
  LinearFilter,
  Mesh,
  MeshLambertMaterial,
  NearestFilter,
  PlaneGeometry,
  SRGBColorSpace,
} from "three";
import type { Marker } from "../core";

const LOG = "#5C3D1E";
const PLANKS = "#AA8850";

function makeLabelTexture(text: string): CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const c = document.createElement("canvas");
  c.width = 128;
  c.height = 64;
  const ctx = c.getContext("2d");
  if (!ctx) return null;
  const draw = (font: string) => {
    ctx.fillStyle = PLANKS;
    ctx.fillRect(0, 0, 128, 64);
    ctx.strokeStyle = "#5C3D1E";
    ctx.lineWidth = 4; // 2px visible (clipped by canvas edge)
    ctx.strokeRect(0, 0, 128, 64);
    ctx.fillStyle = "#3A2A14";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = font;
    ctx.fillText(text, 64, 34);
  };
  draw("44px VT323, Jersey10, monospace");
  const tex = new CanvasTexture(c);
  tex.magFilter = NearestFilter;
  tex.minFilter = LinearFilter;
  tex.generateMipmaps = false;
  tex.colorSpace = SRGBColorSpace;
  // Redraw once fonts are available.
  if (document.fonts?.load) {
    Promise.all([document.fonts.load("44px VT323"), document.fonts.load("44px Jersey10")])
      .then(() => {
        draw("44px VT323, Jersey10, monospace");
        tex.needsUpdate = true;
      })
      .catch(() => undefined);
  }
  return tex;
}

/** Renders every `year_sign` marker: two log posts and a planks board with the year. */
export default function YearSigns({ markers }: { markers: Marker[] }) {
  const signs = useMemo(() => markers.filter((m) => m.kind === "year_sign"), [markers]);

  const { root, dispose } = useMemo(() => {
    const root = new Group();
    const postGeo = new BoxGeometry(0.3, 2.6, 0.3);
    const boardGeo = new BoxGeometry(2.4, 1.2, 0.2);
    const faceGeo = new PlaneGeometry(2.4, 1.2);
    const postMat = new MeshLambertMaterial({ color: LOG });
    const boardMat = new MeshLambertMaterial({ color: PLANKS });
    const textures = new Map<string, CanvasTexture | null>();
    const faceMats: MeshLambertMaterial[] = [];

    for (const m of signs) {
      const label = m.label ?? "";
      let tex = textures.get(label);
      if (tex === undefined) {
        tex = makeLabelTexture(label);
        textures.set(label, tex);
      }
      const g = new Group();
      g.position.set(m.pos[0], m.pos[1], m.pos[2]);
      g.rotation.y = m.yaw ?? 0;
      for (const dx of [-1.0, 1.0]) {
        const p = new Mesh(postGeo, postMat);
        p.position.set(dx, 1.3, 0);
        p.castShadow = true;
        g.add(p);
      }
      const board = new Mesh(boardGeo, boardMat);
      board.position.set(0, 2.3, 0.0);
      board.castShadow = true;
      g.add(board);
      if (tex) {
        const fm = new MeshLambertMaterial({ map: tex });
        faceMats.push(fm);
        const face = new Mesh(faceGeo, fm);
        face.position.set(0, 2.3, -0.11);
        face.rotation.y = Math.PI; // faces -z (yaw 0 forward)
        g.add(face);
      }
      root.add(g);
    }
    const dispose = () => {
      postGeo.dispose();
      boardGeo.dispose();
      faceGeo.dispose();
      postMat.dispose();
      boardMat.dispose();
      faceMats.forEach((f) => f.dispose());
      textures.forEach((t) => t?.dispose());
    };
    return { root, dispose };
  }, [signs]);

  useEffect(() => dispose, [dispose]);

  return <primitive object={root} />;
}
