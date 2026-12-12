// 3D half of the editor. Must be rendered INSIDE the R3F <Canvas> while the
// editor is active. Owns: fly camera, mouse/keyboard handling, ghost preview,
// marker gizmos. State is shared with EditorPanel through editorStore.
import { useEffect, useMemo, useRef } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
  BoxGeometry,
  Color,
  EdgesGeometry,
  Euler,
  InstancedMesh,
  LineSegments,
  Matrix4,
  Mesh,
  Vector3,
} from "three";
import { WORLD_BOUNDS, game } from "../core";
import type { InputManager } from "../input";
import type { Marker, Vec3 } from "../core";
import { BLOCKS, blockById, isSolidAt, raycastVoxel } from "../world";
import type { VoxelHit, WorldData } from "../world";
import { PREFABS } from "../worldgen";
import {
  brushBounds,
  forBox,
  forBrush,
  forLine,
} from "./editorOps";
import type { SetFn } from "./editorOps";
import {
  MARKER_COLORS,
  TOOLS,
  editor,
  emit,
  history,
  resetTransient,
  setEditor,
  setStatus,
  useEditorState,
} from "./editorStore";
import {
  deleteMarker,
  nudgeMarker,
  placeMarker,
  redo,
  undo,
} from "./editorActions";

export interface EditorSceneProps {
  world: WorldData;
  /** Accepted for API symmetry; the editor reads raw DOM events itself. */
  input: InputManager;
}

const MAX_GHOST = 4096;
const MAX_FILL = 262144;
const REACH = 160;
const LOOK_SENS = 0.0025;

interface Target {
  hit: VoxelHit | null;
  /** Cell next to the hit face (or a free cell in the air). */
  placeCell: Vec3;
  /** The struck cell, if any. */
  hitCell: Vec3 | null;
  origin: Vector3;
  dir: Vector3;
}

const cellKey = (c: Vec3) => `${c[0]},${c[1]},${c[2]}`;

function isTextTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable;
}

export function EditorScene({ world }: EditorSceneProps) {
  const { camera, gl } = useThree();
  const boxMesh = useRef<Mesh>(null);
  const boxEdges = useRef<LineSegments>(null);
  const inst = useRef<InstancedMesh>(null);
  const edgeGeo = useMemo(() => new EdgesGeometry(new BoxGeometry(1, 1, 1)), []);
  const s = useRef({
    yaw: 0,
    pitch: 0,
    keys: new Set<string>(),
    ndcX: 0,
    ndcY: 0,
    looking: false,
    stroke: false,
    strokeTool: "",
    lastStrokeKey: "",
    lastEmit: 0,
    lastCursor: "",
    ghostKey: "",
  });

  // ── target under the mouse ──
  const tmpDir = useMemo(() => new Vector3(), []);
  const computeTarget = useRef<() => Target>(() => {
    throw new Error("not ready");
  });
  computeTarget.current = () => {
    const st = s.current;
    camera.updateMatrixWorld();
    tmpDir.set(st.ndcX, st.ndcY, 0.5).unproject(camera).sub(camera.position).normalize();
    const origin = camera.position.clone();
    const dir = tmpDir.clone();
    let hit = raycastVoxel(world, origin, dir, REACH, "solid");
    if (hit && hit.face === -1) hit = null;
    if (hit) {
      return {
        hit,
        hitCell: [hit.x, hit.y, hit.z],
        placeCell: [hit.x + hit.normal[0], hit.y + hit.normal[1], hit.z + hit.normal[2]],
        origin,
        dir,
      };
    }
    return {
      hit: null,
      hitCell: null,
      placeCell: [
        Math.floor(origin.x + dir.x * 6),
        Math.floor(origin.y + dir.y * 6),
        Math.floor(origin.z + dir.z * 6),
      ],
      origin,
      dir,
    };
  };

  // ── actions on world (latest closures via ref) ──
  const actions = useRef({
    primary: (_shift: boolean) => {},
    strokeMove: () => {},
    endStroke: () => {},
  });
  actions.current.primary = (shift: boolean) => {
    const t = computeTarget.current();
    const tool = editor.tool;
    const id = editor.blockId;
    switch (tool) {
      case "place": {
        history.edit(world, (set) =>
          forBrush(t.placeCell, editor.brush, (x, y, z) => {
            if (!isSolidAt(world, x, y, z)) set(x, y, z, id);
          }),
        );
        break;
      }
      case "remove":
      case "paint": {
        if (!t.hitCell) return;
        history.begin(world);
        applyStrokeCell(t.hitCell, tool, history.set);
        const st = s.current;
        st.stroke = true;
        st.strokeTool = tool;
        st.lastStrokeKey = cellKey(t.hitCell);
        break;
      }
      case "box":
      case "line": {
        if (!editor.pendingCorner) {
          setEditor({ pendingCorner: t.placeCell, status: `${tool}: pick the second corner` });
          return;
        }
        const a = editor.pendingCorner;
        const b = t.placeCell;
        const fill = shift ? 0 : id;
        if (tool === "box") {
          const vol =
            (Math.abs(a[0] - b[0]) + 1) * (Math.abs(a[1] - b[1]) + 1) * (Math.abs(a[2] - b[2]) + 1);
          if (vol > MAX_FILL) {
            setStatus(`Box too large (${vol} > ${MAX_FILL})`);
            break;
          }
          history.edit(world, (set) => forBox(a, b, (x, y, z) => set(x, y, z, fill)));
        } else {
          history.edit(world, (set) =>
            forLine(a, b, (lx, ly, lz) =>
              forBrush([lx, ly, lz], editor.brush, (x, y, z) => set(x, y, z, fill)),
            ),
          );
        }
        setEditor({ pendingCorner: null, status: shift ? "Cleared" : "Filled" });
        break;
      }
      case "prefab": {
        const p = PREFABS[editor.prefab];
        if (!p) return;
        history.edit(world, (set) => p.build((x, y, z, bid) => void set(x, y, z, bid), t.placeCell, editor.rot));
        break;
      }
      case "marker": {
        const picked = pickMarker(t);
        if (picked) {
          setEditor({ selectedMarker: picked.id });
        } else {
          const c = t.placeCell;
          placeMarker(editor.markerKind, [c[0] + 0.5, c[1], c[2] + 0.5]);
        }
        break;
      }
      case "pick": {
        if (!t.hitCell) return;
        const b = world.get(t.hitCell[0], t.hitCell[1], t.hitCell[2]);
        if (b !== 0) setEditor({ blockId: b, status: `Picked ${blockById(b).name}` });
        break;
      }
    }
  };
  actions.current.strokeMove = () => {
    const st = s.current;
    if (!st.stroke) return;
    const t = computeTarget.current();
    if (!t.hitCell) return;
    const k = cellKey(t.hitCell);
    if (k === st.lastStrokeKey) return;
    st.lastStrokeKey = k;
    applyStrokeCell(t.hitCell, st.strokeTool, history.set);
  };
  actions.current.endStroke = () => {
    const st = s.current;
    if (!st.stroke) return;
    st.stroke = false;
    history.commit();
  };

  function applyStrokeCell(c: Vec3, tool: string, set: SetFn) {
    forBrush(c, editor.brush, (x, y, z) => {
      if (world.get(x, y, z) === 0) return;
      set(x, y, z, tool === "remove" ? 0 : editor.blockId);
    });
  }

  function pickMarker(t: Target): Marker | null {
    let best: Marker | null = null;
    let bestT = Infinity;
    for (const m of game.markers) {
      const cx = m.pos[0] - t.origin.x, cy = m.pos[1] + 0.5 - t.origin.y, cz = m.pos[2] - t.origin.z;
      const along = cx * t.dir.x + cy * t.dir.y + cz * t.dir.z;
      if (along <= 0 || (t.hit && along > t.hit.dist + 1.5)) continue;
      const px = cx - t.dir.x * along, py = cy - t.dir.y * along, pz = cz - t.dir.z * along;
      if (Math.hypot(px, py, pz) < 0.7 && along < bestT) {
        best = m;
        bestT = along;
      }
    }
    return best;
  }

  // ── mount: camera init, listeners ──
  useEffect(() => {
    const st = s.current;
    const acts = actions.current;
    const e = new Euler().setFromQuaternion(camera.quaternion, "YXZ");
    st.yaw = e.y;
    st.pitch = Math.max(-1.55, Math.min(1.55, e.x));
    resetTransient();
    setStatus("Editor ready");
    const el = gl.domElement;

    const onDown = (ev: PointerEvent) => {
      if (ev.button === 2 || ev.button === 1) {
        st.looking = true;
        try { el.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
        ev.preventDefault();
      } else if (ev.button === 0) {
        updateNdc(ev);
        try { el.setPointerCapture(ev.pointerId); } catch { /* ignore */ }
        actions.current.primary(ev.shiftKey);
      }
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.button === 2 || ev.button === 1) st.looking = false;
      if (ev.button === 0) actions.current.endStroke();
      try { el.releasePointerCapture(ev.pointerId); } catch { /* ignore */ }
    };
    const updateNdc = (ev: PointerEvent) => {
      const r = el.getBoundingClientRect();
      st.ndcX = ((ev.clientX - r.left) / r.width) * 2 - 1;
      st.ndcY = -((ev.clientY - r.top) / r.height) * 2 + 1;
    };
    const onMove = (ev: PointerEvent) => {
      updateNdc(ev);
      if (st.looking) {
        st.yaw -= ev.movementX * LOOK_SENS;
        st.pitch = Math.max(-1.55, Math.min(1.55, st.pitch - ev.movementY * LOOK_SENS));
      } else if (ev.buttons & 1) {
        actions.current.strokeMove();
      }
    };
    const onWheel = (ev: WheelEvent) => {
      ev.preventDefault();
      const f = ev.deltaY < 0 ? 1.15 : 1 / 1.15;
      setEditor({ speed: Math.max(2, Math.min(120, Math.round(editor.speed * f * 10) / 10)) });
    };
    const onCtx = (ev: Event) => ev.preventDefault();

    const onKeyDown = (ev: KeyboardEvent) => {
      if (isTextTarget(ev.target)) return;
      const code = ev.code;
      const mod = ev.ctrlKey || ev.metaKey;
      if (mod && code === "KeyZ") {
        ev.preventDefault();
        if (ev.shiftKey) redo(world);
        else undo(world);
        return;
      }
      if (mod && code === "KeyY") {
        ev.preventDefault();
        redo(world);
        return;
      }
      const dm = /^Digit([1-9])$/.exec(code);
      if (dm) {
        const n = Number(dm[1]);
        if (mod || ev.altKey) {
          ev.preventDefault();
          const nonAir = BLOCKS.filter((b) => b.id !== 0);
          const b = nonAir[n - 1];
          if (b) setEditor({ blockId: b.id, status: `Block: ${b.name}` });
        } else if (n <= TOOLS.length) {
          setEditor({ tool: TOOLS[n - 1].id, pendingCorner: null });
        }
        return;
      }
      if (mod) return;
      switch (code) {
        case "BracketLeft":
          setEditor({ brush: Math.max(1, editor.brush - 1) });
          return;
        case "BracketRight":
          setEditor({ brush: Math.min(5, editor.brush + 1) });
          return;
        case "KeyR":
          setEditor({ rot: (editor.rot + 1) & 3 });
          return;
        case "Escape":
          setEditor({ pendingCorner: null, selectedMarker: null });
          return;
        case "Delete":
        case "Backspace":
          if (editor.selectedMarker) deleteMarker(editor.selectedMarker);
          return;
        case "ArrowLeft":
        case "ArrowRight":
        case "ArrowUp":
        case "ArrowDown":
        case "PageUp":
        case "PageDown": {
          if (!editor.selectedMarker) return;
          ev.preventDefault();
          const dx = code === "ArrowRight" ? 1 : code === "ArrowLeft" ? -1 : 0;
          const dz = code === "ArrowDown" ? 1 : code === "ArrowUp" ? -1 : 0;
          const dy = code === "PageUp" ? 1 : code === "PageDown" ? -1 : 0;
          nudgeMarker(editor.selectedMarker, dx, dy, dz);
          return;
        }
        default:
          st.keys.add(code);
      }
    };
    const onKeyUp = (ev: KeyboardEvent) => {
      st.keys.delete(ev.code);
    };
    const onBlur = () => {
      st.keys.clear();
      st.looking = false;
      actions.current.endStroke();
    };

    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("wheel", onWheel, { passive: false });
    el.addEventListener("contextmenu", onCtx);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("wheel", onWheel);
      el.removeEventListener("contextmenu", onCtx);
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
      acts.endStroke();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [camera, gl, world]);

  // ── per frame ──
  const fwd = useMemo(() => new Vector3(), []);
  const mtx = useMemo(() => new Matrix4(), []);
  const col = useMemo(() => new Color(), []);

  useFrame((_, rawDt) => {
    const st = s.current;
    const dt = Math.min(rawDt, 0.1);
    // fly camera
    const k = st.keys;
    const sp = editor.speed * (k.has("ShiftLeft") || k.has("ShiftRight") ? 4 : 1) * dt;
    const cy = Math.cos(st.pitch), sy = Math.sin(st.pitch);
    const sinY = Math.sin(st.yaw), cosY = Math.cos(st.yaw);
    fwd.set(-sinY * cy, sy, -cosY * cy);
    let mx = 0, my = 0, mz = 0;
    if (k.has("KeyW")) { mx += fwd.x; my += fwd.y; mz += fwd.z; }
    if (k.has("KeyS")) { mx -= fwd.x; my -= fwd.y; mz -= fwd.z; }
    if (k.has("KeyD")) { mx += cosY; mz -= sinY; }
    if (k.has("KeyA")) { mx -= cosY; mz += sinY; }
    if (k.has("KeyE")) my += 1;
    if (k.has("KeyQ")) my -= 1;
    const p = camera.position;
    p.x = Math.max(WORLD_BOUNDS.minX - 16, Math.min(WORLD_BOUNDS.maxX + 16, p.x + mx * sp));
    p.y = Math.max(-8, Math.min(WORLD_BOUNDS.maxY + 48, p.y + my * sp));
    p.z = Math.max(WORLD_BOUNDS.minZ - 16, Math.min(WORLD_BOUNDS.maxZ + 16, p.z + mz * sp));
    camera.rotation.order = "YXZ";
    camera.rotation.set(st.pitch, st.yaw, 0);

    // target + ghost
    const t = computeTarget.current();
    const tool = editor.tool;
    const usesHit = tool === "remove" || tool === "paint" || tool === "pick";
    const cell = usesHit ? t.hitCell : t.placeCell;
    const blockCol = blockById(editor.blockId).colors.side;

    let showBox = false;
    let showInst = 0;
    let bMin: Vec3 = [0, 0, 0], bMax: Vec3 = [0, 0, 0];
    let boxColor = blockCol;
    const wantInst = tool === "prefab" || (tool === "line" && editor.pendingCorner !== null);
    if (cell) {
      if (tool === "box" && editor.pendingCorner) {
        const a = editor.pendingCorner;
        bMin = [Math.min(a[0], cell[0]), Math.min(a[1], cell[1]), Math.min(a[2], cell[2])];
        bMax = [Math.max(a[0], cell[0]), Math.max(a[1], cell[1]), Math.max(a[2], cell[2])];
        showBox = true;
      } else if (!wantInst) {
        const n = tool === "box" || tool === "marker" || tool === "pick" ? 1 : editor.brush;
        const b = brushBounds(cell, n);
        bMin = b.min;
        bMax = b.max;
        showBox = true;
        if (tool === "remove") boxColor = "#E5484D";
        else if (tool === "pick") boxColor = "#F0EAD6";
        else if (tool === "marker") boxColor = MARKER_COLORS[editor.markerKind];
      }
      if (wantInst && inst.current) {
        const gk = `${tool}|${cellKey(cell)}|${editor.rot}|${editor.prefab}|${editor.brush}|${editor.blockId}|${editor.pendingCorner ? cellKey(editor.pendingCorner) : ""}`;
        const im = inst.current;
        if (gk !== st.ghostKey) {
          st.ghostKey = gk;
          let n = 0;
          const put = (x: number, y: number, z: number, hex: string) => {
            if (n >= MAX_GHOST) return;
            mtx.makeTranslation(x + 0.5, y + 0.5, z + 0.5);
            im.setMatrixAt(n, mtx);
            im.setColorAt(n, col.set(hex));
            n++;
          };
          if (tool === "prefab") {
            const pf = PREFABS[editor.prefab];
            if (pf) pf.build((x, y, z, id) => { if (id !== 0) put(x, y, z, blockById(id).colors.side); }, cell, editor.rot);
          } else if (editor.pendingCorner) {
            forLine(editor.pendingCorner, cell, (lx, ly, lz) =>
              forBrush([lx, ly, lz], editor.brush, (x, y, z) => put(x, y, z, blockCol)),
            );
          }
          im.count = n;
          im.instanceMatrix.needsUpdate = true;
          if (im.instanceColor) im.instanceColor.needsUpdate = true;
        }
        showInst = im.count;
      }
    }
    if (inst.current) inst.current.visible = showInst > 0;
    if (!wantInst) st.ghostKey = "";

    const bm = boxMesh.current, be = boxEdges.current;
    if (bm && be) {
      bm.visible = be.visible = showBox;
      if (showBox) {
        const cx = (bMin[0] + bMax[0] + 1) / 2, cy2 = (bMin[1] + bMax[1] + 1) / 2, cz = (bMin[2] + bMax[2] + 1) / 2;
        const sx = bMax[0] - bMin[0] + 1, sy2 = bMax[1] - bMin[1] + 1, sz = bMax[2] - bMin[2] + 1;
        bm.position.set(cx, cy2, cz);
        bm.scale.set(sx + 0.02, sy2 + 0.02, sz + 0.02);
        be.position.copy(bm.position);
        be.scale.copy(bm.scale);
        (bm.material as unknown as { color: Color }).color.set(boxColor);
        (be.material as unknown as { color: Color }).color.set(boxColor);
      }
    }

    // store sync (throttled)
    editor.camPos = [p.x, p.y, p.z];
    editor.camYaw = st.yaw;
    const ck = cell ? cellKey(cell) : "";
    const nowMs = performance.now();
    if (ck !== st.lastCursor || nowMs - st.lastEmit > 200) {
      st.lastCursor = ck;
      st.lastEmit = nowMs;
      editor.cursor = cell;
      emit();
    }
  });

  return (
    <group>
      <mesh ref={boxMesh} visible={false} renderOrder={5}>
        <boxGeometry args={[1, 1, 1]} />
        <meshBasicMaterial transparent opacity={0.28} depthWrite={false} />
      </mesh>
      <lineSegments ref={boxEdges} geometry={edgeGeo} visible={false} renderOrder={6}>
        <lineBasicMaterial />
      </lineSegments>
      <instancedMesh
        ref={inst}
        args={[undefined, undefined, MAX_GHOST]}
        frustumCulled={false}
        visible={false}
        renderOrder={5}
      >
        <boxGeometry args={[1.0, 1.0, 1.0]} />
        <meshBasicMaterial transparent opacity={0.5} depthWrite={false} />
      </instancedMesh>
      <MarkerGizmos />
    </group>
  );
}

function MarkerGizmos() {
  const st = useEditorState();
  // game.markers is mutated in place; st.version changes on every edit.
  return (
    <group>
      {game.markers.map((m) => (
        <Gizmo key={m.id} m={m} selected={m.id === st.selectedMarker} />
      ))}
    </group>
  );
}

function Gizmo({ m, selected }: { m: Marker; selected: boolean }) {
  const color = MARKER_COLORS[m.kind];
  const r = selected ? 0.5 : 0.35;
  const ringR = m.kind === "career_zone" ? (m.radius ?? 9) : 0;
  return (
    <group position={[m.pos[0], m.pos[1], m.pos[2]]}>
      <mesh position={[0, 0.5, 0]} renderOrder={10}>
        <sphereGeometry args={[r, 12, 8]} />
        <meshBasicMaterial color={color} depthTest={false} transparent opacity={0.9} />
      </mesh>
      <mesh position={[0, 0.25, 0]} renderOrder={10}>
        <cylinderGeometry args={[0.04, 0.04, 0.5, 6]} />
        <meshBasicMaterial color={color} depthTest={false} />
      </mesh>
      {selected && (
        <mesh position={[0, 0.5, 0]} renderOrder={11}>
          <sphereGeometry args={[0.65, 12, 8]} />
          <meshBasicMaterial color="#F0EAD6" wireframe depthTest={false} />
        </mesh>
      )}
      <group rotation={[0, m.yaw ?? 0, 0]} position={[0, 0.5, 0]}>
        <mesh position={[0, 0, -0.85]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={10}>
          <coneGeometry args={[0.15, 0.4, 8]} />
          <meshBasicMaterial color="#F0EAD6" depthTest={false} />
        </mesh>
      </group>
      {ringR > 0 && (
        <mesh position={[0, 0.1, 0]} rotation={[-Math.PI / 2, 0, 0]} renderOrder={4}>
          <ringGeometry args={[Math.max(0.1, ringR - 0.15), ringR, 64]} />
          <meshBasicMaterial color={color} transparent opacity={0.6} side={2} depthWrite={false} />
        </mesh>
      )}
    </group>
  );
}

export default EditorScene;
