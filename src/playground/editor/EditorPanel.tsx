// DOM overlay half of the editor: top bar, palette/tools (left), prefab and
// marker inspector (right). Only the panels capture pointer events.
import { useEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { game } from "../core";
import type { Marker } from "../core";
import { BLOCKS, blockById } from "../world";
import type { WorldData } from "../world";
import { PREFABS } from "../worldgen";
import { experiences } from "../../data/experiences";
import type { InputManager } from "../input";
import {
  MARKER_COLORS,
  MARKER_KINDS,
  TOOLS,
  editor,
  history,
  setEditor,
  setStatus,
  useEditorState,
} from "./editorStore";
import {
  autosave,
  deleteMarker,
  exportWorld,
  findMarker,
  hasAutosave,
  importWorldFile,
  placePlayerAtCamera,
  redo,
  regenerate,
  restoreAutosave,
  undo,
  updateMarker,
} from "./editorActions";

export interface EditorPanelProps {
  world: WorldData;
  input: InputManager;
  onExit: () => void;
}

const C = { bg: "rgba(13,13,18,0.85)", accent: "#78B04A", text: "#F0EAD6", dim: "#8B8B8B" };
const label: CSSProperties = { fontFamily: "'Jersey10', monospace", fontSize: 18, color: C.text, letterSpacing: 1 };
const value: CSSProperties = { fontFamily: "'VT323', monospace", fontSize: 18, color: C.text };
const panel: CSSProperties = {
  position: "fixed",
  background: C.bg,
  border: `2px solid ${C.accent}`,
  padding: 8,
  pointerEvents: "auto",
  userSelect: "none",
  boxSizing: "border-box",
  zIndex: 60,
};
const btn = (active = false, disabled = false): CSSProperties => ({
  ...label,
  background: active ? C.accent : "transparent",
  color: active ? "#0D0D12" : C.text,
  border: `2px solid ${active ? C.accent : "#4A4A55"}`,
  padding: "2px 8px",
  cursor: disabled ? "default" : "pointer",
  opacity: disabled ? 0.4 : 1,
});
const field: CSSProperties = {
  ...value,
  background: "#0D0D12",
  color: C.text,
  border: "2px solid #4A4A55",
  padding: "0 4px",
  width: 70,
  outline: "none",
};

const Row = ({ children }: { children: ReactNode }) => (
  <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap", marginBottom: 6 }}>{children}</div>
);
const Title = ({ children }: { children: ReactNode }) => (
  <div style={{ ...label, color: C.accent, marginBottom: 4 }}>{children}</div>
);

const fmt = (n: number) => n.toFixed(1);

export function EditorPanel({ world, onExit }: EditorPanelProps) {
  const st = useEditorState();
  const [seedText, setSeedText] = useState(String(editor.seed));
  const [autosaved, setAutosaved] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const lastSavedEdit = useRef(-1);

  useEffect(() => {
    setAutosaved(hasAutosave());
    const id = window.setInterval(() => {
      if (history.editCount === lastSavedEdit.current) return;
      if (autosave(world)) {
        lastSavedEdit.current = history.editCount;
        setAutosaved(true);
      } else {
        setStatus("Autosave failed (storage full?)");
      }
    }, 10000);
    return () => window.clearInterval(id);
  }, [world]);

  const block = blockById(st.blockId);
  const marker = findMarker(st.selectedMarker);
  const nonAir = BLOCKS.filter((b) => b.id !== 0);

  return (
    <>
      {/* top bar */}
      {/* one row that scrolls sideways on narrow screens, so the side panels below never overlap it */}
      <div style={{ ...panel, top: 0, left: 0, right: 0, height: 48, borderWidth: "0 0 2px 0", display: "flex", gap: 10, alignItems: "center", flexWrap: "nowrap", overflowX: "auto", overflowY: "hidden", whiteSpace: "nowrap" }}>
        <span style={{ ...label, color: C.accent }}>EDITOR</span>
        <span style={value}>
          {TOOLS.find((t) => t.id === st.tool)?.label} | {block.name} | brush {st.brush}
          {st.tool === "prefab" ? ` | ${st.prefab} r${st.rot * 90}` : ""}
          {st.cursor ? ` | ${st.cursor.join(",")}` : ""}
        </span>
        <span style={{ ...value, color: C.dim }}>
          cam {fmt(st.camPos[0])},{fmt(st.camPos[1])},{fmt(st.camPos[2])} @{st.speed}
        </span>
        <span style={{ flex: 1, ...value, color: C.accent }}>{st.status}</span>
        <button style={btn(false, !st.canUndo)} onClick={() => undo(world)}>Undo</button>
        <button style={btn(false, !st.canRedo)} onClick={() => redo(world)}>Redo</button>
        <input
          style={{ ...field, width: 80 }}
          value={seedText}
          onChange={(e) => setSeedText(e.target.value)}
          aria-label="seed"
        />
        <button
          style={btn()}
          onClick={() => {
            const n = Number(seedText);
            if (!Number.isFinite(n)) return setStatus("Seed must be a number");
            if (window.confirm(`Regenerate world with seed ${n}? Current edits are lost.`)) regenerate(world, Math.floor(n));
          }}
        >
          Regenerate (seed)
        </button>
        <button style={btn()} onClick={() => fileRef.current?.click()}>Import JSON</button>
        <input
          ref={fileRef}
          type="file"
          accept="application/json,.json"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void importWorldFile(world, f).then(() => setSeedText(String(editor.seed)));
          }}
        />
        <button style={btn()} onClick={() => exportWorld(world)}>Export JSON</button>
        <button
          style={btn(false, !autosaved)}
          disabled={!autosaved}
          onClick={() => {
            restoreAutosave(world);
            setSeedText(String(editor.seed));
          }}
        >
          Restore autosave
        </button>
        <button
          style={{ ...btn(true) }}
          onClick={() => {
            placePlayerAtCamera(world);
            onExit();
          }}
        >
          Play here
        </button>
      </div>

      {/* left: tools + palette */}
      <div style={{ ...panel, top: 56, left: 8, width: 230, maxHeight: "calc(100vh - 72px)", overflowY: "auto", overflowX: "hidden" }}>
        <Title>TOOLS</Title>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 4, marginBottom: 8 }}>
          {TOOLS.map((t) => (
            <button
              key={t.id}
              style={{ ...btn(st.tool === t.id), fontSize: 15, padding: "2px 4px", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
              onClick={() => setEditor({ tool: t.id, pendingCorner: null })}
            >
              {t.key} {t.label}
            </button>
          ))}
        </div>
        <Row>
          <span style={label}>Brush</span>
          <button style={btn()} onClick={() => setEditor({ brush: Math.max(1, st.brush - 1) })}>[</button>
          <span style={value}>{st.brush}</span>
          <button style={btn()} onClick={() => setEditor({ brush: Math.min(5, st.brush + 1) })}>]</button>
        </Row>
        <Row>
          <span style={label}>Fly speed</span>
          <input
            type="range"
            min={2}
            max={120}
            value={st.speed}
            onChange={(e) => setEditor({ speed: Number(e.target.value) })}
            style={{ width: 90, accentColor: C.accent }}
          />
          <span style={value}>{st.speed}</span>
        </Row>
        <Title>PALETTE (ctrl/alt+1..9)</Title>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(6, 1fr)", gap: 4 }}>
          {nonAir.map((b) => (
            <button
              key={b.id}
              title={b.name}
              onClick={() => setEditor({ blockId: b.id })}
              style={{
                height: 26,
                padding: 0,
                cursor: "pointer",
                background: `linear-gradient(${b.colors.top} 35%, ${b.colors.side} 35%)`,
                border: `2px solid ${st.blockId === b.id ? C.text : "#0D0D12"}`,
                outline: st.blockId === b.id ? `2px solid ${C.accent}` : "none",
                opacity: b.transparent ? 0.7 : 1,
              }}
            />
          ))}
        </div>
        <div style={{ ...value, marginTop: 4 }}>{block.name}</div>
        <div style={{ ...value, color: C.dim, marginTop: 6, fontSize: 16, lineHeight: "16px" }}>
          WASD fly, Q/E down/up, Shift x4
          <br />RMB/MMB drag look, wheel speed
          <br />LMB apply, Shift+LMB box/line clears
          <br />R rotate prefab, [ ] brush
          <br />Ctrl+Z / Ctrl+Y undo/redo
          <br />Arrows/PgUp/PgDn nudge marker
          <br />Del removes selected marker
        </div>
      </div>

      {/* right: prefab / marker */}
      <div style={{ ...panel, top: 56, right: 8, width: 230, maxHeight: "calc(100vh - 72px)", overflowY: "auto" }}>
        {st.tool === "prefab" && (
          <>
            <Title>PREFAB (R rotates)</Title>
            {Object.keys(PREFABS).map((k) => (
              <button
                key={k}
                style={{ ...btn(st.prefab === k), display: "block", width: "100%", textAlign: "left", marginBottom: 3 }}
                onClick={() => setEditor({ prefab: k })}
              >
                {PREFABS[k].name} {PREFABS[k].size.join("x")}
              </button>
            ))}
            <button style={btn()} onClick={() => setEditor({ rot: (st.rot + 1) & 3 })}>Rotate ({st.rot * 90})</button>
          </>
        )}
        {st.tool === "marker" && (
          <>
            <Title>NEW MARKER KIND</Title>
            {MARKER_KINDS.map((k) => (
              <button
                key={k}
                style={{ ...btn(st.markerKind === k), display: "block", width: "100%", textAlign: "left", marginBottom: 3, border: `2px solid ${MARKER_COLORS[k]}` }}
                onClick={() => setEditor({ markerKind: k })}
              >
                {k}
              </button>
            ))}
          </>
        )}
        <Title>MARKERS ({game.markers.length})</Title>
        <div style={{ maxHeight: 120, overflowY: "auto", marginBottom: 6 }}>
          {game.markers.map((m) => (
            <div
              key={m.id}
              onClick={() => setEditor({ selectedMarker: m.id })}
              style={{ ...value, fontSize: 16, cursor: "pointer", color: m.id === st.selectedMarker ? C.accent : C.text }}
            >
              <span style={{ color: MARKER_COLORS[m.kind] }}>*</span> {m.kind} {m.label ?? ""} {m.careerIndex ?? ""}
            </div>
          ))}
        </div>
        {marker && <MarkerInspector marker={marker} />}
      </div>
    </>
  );
}

function MarkerInspector({ marker: m }: { marker: Marker }) {
  const num = (v: string, fallback: number) => (Number.isFinite(Number(v)) && v !== "" ? Number(v) : fallback);
  const exp = m.careerIndex !== undefined ? experiences[m.careerIndex] : undefined;
  return (
    <div style={{ borderTop: `2px solid ${C.accent}`, paddingTop: 6 }}>
      <Title>{m.kind}</Title>
      <Row>
        <span style={label}>Pos</span>
        {[0, 1, 2].map((i) => (
          <input
            key={i}
            style={{ ...field, width: 52 }}
            type="number"
            step={0.5}
            value={m.pos[i]}
            onChange={(e) => {
              const p: [number, number, number] = [m.pos[0], m.pos[1], m.pos[2]];
              p[i] = num(e.target.value, p[i]);
              updateMarker(m.id, { pos: p }, "pos");
            }}
          />
        ))}
      </Row>
      <Row>
        <span style={label}>Yaw deg</span>
        <input
          style={field}
          type="number"
          step={5}
          value={Math.round(((m.yaw ?? 0) * 180) / Math.PI)}
          onChange={(e) => updateMarker(m.id, { yaw: (num(e.target.value, 0) * Math.PI) / 180 }, "yaw")}
        />
      </Row>
      {(m.kind === "year_sign" || m.kind === "checkpoint") && (
        <Row>
          <span style={label}>Label</span>
          <input style={{ ...field, width: 130 }} value={m.label ?? ""} onChange={(e) => updateMarker(m.id, { label: e.target.value }, "label")} />
        </Row>
      )}
      {m.kind === "career_zone" && (
        <>
          <Row>
            <span style={label}>Career #</span>
            <input
              style={field}
              type="number"
              min={0}
              max={experiences.length - 1}
              value={m.careerIndex ?? 0}
              onChange={(e) =>
                updateMarker(m.id, { careerIndex: Math.max(0, Math.min(experiences.length - 1, Math.floor(num(e.target.value, 0)))) }, "career")
              }
            />
          </Row>
          {exp && <div style={{ ...value, fontSize: 16, color: C.dim, marginBottom: 6 }}>{exp.title}</div>}
          <Row>
            <span style={label}>Radius</span>
            <input
              style={field}
              type="number"
              min={1}
              value={m.radius ?? 9}
              onChange={(e) => updateMarker(m.id, { radius: Math.max(1, num(e.target.value, 9)) }, "radius")}
            />
          </Row>
        </>
      )}
      <button style={{ ...btn(), border: "2px solid #E5484D" }} onClick={() => deleteMarker(m.id)}>Delete marker</button>
    </div>
  );
}

export default EditorPanel;
