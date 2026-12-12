import { useState, type CSSProperties, type SyntheticEvent } from "react";
import { useHud } from "../../playground/core";
import {
  TIME_PRESETS,
  formatClock12,
  setTimeFlow,
  setTimeOfDay,
  setTimePreset,
  useTimeFlow,
  type TimePreset,
} from "../../playground/env";
import { C, FONT_B, FONT_H, panel } from "./ui";

const PRESETS: { id: TimePreset; label: string }[] = [
  { id: "sunrise", label: "SUNRISE" },
  { id: "noon", label: "NOON" },
  { id: "sunset", label: "SUNSET" },
  { id: "midnight", label: "MIDNIGHT" },
];

/** Keep clicks / keys on the controls away from the game's window-level input handlers. */
const isolate = {
  onMouseDown: (e: SyntheticEvent) => e.stopPropagation(),
  onPointerDown: (e: SyntheticEvent) => e.stopPropagation(),
  onTouchStart: (e: SyntheticEvent) => e.stopPropagation(),
  onKeyDown: (e: SyntheticEvent) => e.stopPropagation(),
  onKeyUp: (e: SyntheticEvent) => e.stopPropagation(),
};

const btn = (active: boolean, accent: string = C.grass): CSSProperties => ({
  fontFamily: FONT_H,
  fontSize: "1.15rem",
  letterSpacing: "0.06em",
  color: active ? C.obsidian : C.text,
  background: active ? accent : C.coal,
  border: `2px solid ${active ? accent : C.border}`,
  padding: "0.15rem 0.5rem",
  cursor: "pointer",
  textAlign: "center",
  flex: 1,
});

const blurAfter = (fn: () => void) => (e: SyntheticEvent<HTMLElement>) => {
  fn();
  // a focused button would be re-triggered by Space / Enter while driving
  e.currentTarget.blur();
};

/** Presets, time slider and flow controls. Used by the HUD popup and the pause menu. */
export function TimeControls() {
  const hud = useHud();
  const flow = useTimeFlow();
  const mins = Math.floor((((hud.timeOfDay % 1) + 1) % 1) * 1440);
  const nearest = PRESETS.reduce(
    (best, p) => {
      const d = Math.abs(TIME_PRESETS[p.id] - hud.timeOfDay);
      const dd = Math.min(d, 1 - d);
      return dd < best.d ? { id: p.id, d: dd } : best;
    },
    { id: "noon" as TimePreset, d: 1 },
  );

  return (
    <div {...isolate} style={{ display: "flex", flexDirection: "column", gap: 8, fontFamily: FONT_B, color: C.text }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
        {PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            style={btn(nearest.d < 0.03 && nearest.id === p.id, p.id === "midnight" ? "#7f93ff" : C.gold)}
            onClick={blurAfter(() => setTimePreset(p.id))}
          >
            {p.label}
          </button>
        ))}
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ fontSize: "1rem", color: C.dim, minWidth: 64 }}>{formatClock12(hud.timeOfDay)}</span>
        <input
          type="range"
          min={0}
          max={1439}
          step={1}
          value={mins}
          aria-label="Time of day"
          onChange={(e) => setTimeOfDay(Number(e.target.value) / 1440)}
          onPointerUp={(e) => e.currentTarget.blur()}
          style={{ flex: 1, accentColor: C.gold, cursor: "pointer" }}
        />
      </div>
      <div style={{ display: "flex", gap: 6 }}>
        <button
          type="button"
          style={{ ...btn(!flow.paused), flex: 2 }}
          onClick={blurAfter(() => setTimeFlow({ paused: !flow.paused }))}
        >
          FLOW: {flow.paused ? "OFF" : "ON"}
        </button>
        <button type="button" style={btn(flow.speed === 1, C.gold)} onClick={blurAfter(() => setTimeFlow({ speed: 1 }))}>
          1x
        </button>
        <button type="button" style={btn(flow.speed === 4, C.gold)} onClick={blurAfter(() => setTimeFlow({ speed: 4 }))}>
          4x
        </button>
      </div>
    </div>
  );
}

/** HUD clock that doubles as the button opening the time panel. */
export default function TimePanel({ compact = false }: { compact?: boolean }) {
  const hud = useHud();
  const flow = useTimeFlow();
  const [open, setOpen] = useState(false);
  const night = hud.timeOfDay < 0.22 || hud.timeOfDay > 0.78;

  return (
    <div style={{ position: "relative", pointerEvents: "auto" }} {...isolate}>
      <button
        type="button"
        className="pixel-corners"
        aria-label="Time of day"
        aria-expanded={open}
        onClick={blurAfter(() => setOpen((o) => !o))}
        style={{
          ...panel,
          padding: compact ? "0.2rem 0.5rem" : "0.2rem 0.8rem",
          fontFamily: FONT_H,
          fontSize: compact ? "1.15rem" : "1.3rem",
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          gap: compact ? 5 : 8,
          border: `2px solid ${open ? C.gold : C.border}`,
        }}
      >
        <span aria-hidden style={{ width: compact ? 9 : 12, height: compact ? 9 : 12, background: night ? "#aab4cc" : C.gold, display: "inline-block" }} />
        {formatClock12(hud.timeOfDay)}
        {flow.paused && !compact && <span style={{ fontSize: "0.9rem", color: C.dim }}>HOLD</span>}
      </button>
      {open && (
        <div
          className="pixel-corners"
          style={{
            ...panel,
            // phones: the clock sits mid-bar, so a right-anchored 270 px popup would run off the
            // left edge; span the viewport under the top bar instead
            ...(compact
              ? { position: "fixed" as const, top: 56, left: 12, right: 12 }
              : { position: "absolute" as const, top: "calc(100% + 8px)", right: 0, width: 270 }),
            padding: "0.7rem",
            zIndex: 20,
          }}
        >
          <div style={{ fontFamily: FONT_H, fontSize: "1.2rem", color: C.grass, marginBottom: 6, letterSpacing: "0.08em" }}>
            TIME OF DAY
          </div>
          <TimeControls />
        </div>
      )}
    </div>
  );
}
