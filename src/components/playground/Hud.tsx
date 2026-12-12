import { useEffect, useState } from "react";
import Link from "next/link";
import { updateSettings, useHud } from "../../playground/core";
import * as sim from "../../playground/sim";
import { C, FONT_B, FONT_H, panel } from "./ui";
import TimePanel from "./TimePanel";

interface LapInfo {
  lap: number;
  lastLapTime: number;
  bestLapTime: number;
  currentLapTime: number;
}
/** The sim module exports these once the lap system lands; guard so the HUD works without. */
const simApi = sim as unknown as { getWrongWay?: () => boolean; getLapInfo?: () => LapInfo };

function formatLap(sec: number | null | undefined) {
  if (sec === null || sec === undefined || !Number.isFinite(sec) || sec <= 0) return "--:--.-";
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

const SEGMENTS = 20;
const MAX_KMH = 150;

/** Pixel-art left arrow drawn as SVG: the font glyph sits on a different baseline than the label. */
function BackArrow() {
  return (
    <svg
      aria-hidden
      viewBox="0 0 10 10"
      width="0.75em"
      height="0.75em"
      shapeRendering="crispEdges"
      fill="currentColor"
      style={{ display: "block", flex: "none" }}
    >
      <rect x="0" y="4" width="1" height="2" />
      <rect x="1" y="3" width="1" height="4" />
      <rect x="2" y="2" width="1" height="6" />
      <rect x="3" y="1" width="1" height="8" />
      <rect x="4" y="4" width="6" height="2" />
    </svg>
  );
}

function useNarrow() {
  const [n, setN] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const f = () => setN(mq.matches);
    f();
    mq.addEventListener("change", f);
    return () => mq.removeEventListener("change", f);
  }, []);
  return n;
}

export default function Hud() {
  const hud = useHud();
  const narrow = useNarrow();
  const [showHint, setShowHint] = useState(true);
  useEffect(() => {
    const id = setTimeout(() => setShowHint(false), 8000);
    return () => clearTimeout(id);
  }, []);

  const kmh = Math.abs(hud.speed) * 3.6;
  const lit = Math.min(SEGMENTS, Math.round((kmh / MAX_KMH) * SEGMENTS));
  const touch = hud.settings.showTouch;
  const riding = hud.mode === "ride" || hud.mode === "paused";
  const wrongWay = riding && typeof simApi.getWrongWay === "function" && simApi.getWrongWay();
  const lap = typeof simApi.getLapInfo === "function" ? simApi.getLapInfo() : null;

  return (
    <div style={{ position: "absolute", inset: 0, pointerEvents: "none", zIndex: 10, fontFamily: FONT_B, color: C.text }}>
      <Link
        href="/"
        aria-label="Back to portfolio"
        className="pixel-corners"
        style={{
          ...panel,
          position: "absolute",
          top: 12,
          left: 12,
          padding: "0.2rem 0.8rem",
          fontFamily: FONT_H,
          fontSize: "1.3rem",
          letterSpacing: "0.08em",
          color: C.text,
          textDecoration: "none",
          pointerEvents: "auto",
          display: "inline-flex",
          alignItems: "center",
          gap: 8,
          lineHeight: 1,
        }}
      >
        <BackArrow />
        {!narrow && <span style={{ display: "block", lineHeight: 1, paddingTop: "0.08em" }}>PORTFOLIO</span>}
      </Link>

      <div style={{ position: "absolute", top: 12, right: 12, display: "flex", gap: 8, pointerEvents: "auto", marginRight: touch ? 64 : 0 }}>
        <TimePanel compact={narrow} />
        <button
          type="button"
          className="pixel-corners"
          aria-label={hud.settings.muted ? "Unmute" : "Mute"}
          onClick={() => updateSettings({ muted: !hud.settings.muted })}
          style={{ ...panel, padding: narrow ? "0.2rem 0.5rem" : "0.2rem 0.8rem", fontFamily: FONT_H, fontSize: narrow ? "1.15rem" : "1.3rem", cursor: "pointer" }}
        >
          {narrow ? (hud.settings.muted ? "MUTED" : "SOUND") : hud.settings.muted ? "SOUND OFF" : "SOUND ON"}
        </button>
      </div>

      <div style={{ position: "absolute", left: 12, bottom: touch ? 162 : 16, display: "flex", flexDirection: "column", gap: 6 }}>
        <div className="pixel-corners" style={{ ...panel, padding: "0.4rem 0.7rem", minWidth: 220 }}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 6 }}>
            <span style={{ fontFamily: FONT_H, fontSize: "2.4rem", lineHeight: 1 }}>{Math.round(kmh)}</span>
            <span style={{ color: C.dim, fontSize: "1.1rem" }}>KM/H</span>
            {hud.drifting && (
              <span style={{ marginLeft: "auto", fontFamily: FONT_H, fontSize: "1.3rem", color: C.gold }}>DRIFT</span>
            )}
          </div>
          <div style={{ display: "flex", gap: 2, marginTop: 4 }}>
            {Array.from({ length: SEGMENTS }, (_, i) => (
              <div
                key={i}
                style={{
                  flex: 1,
                  height: 10,
                  background: i < lit ? (i > SEGMENTS * 0.75 ? C.gold : C.grass) : "#252530",
                }}
              />
            ))}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 6, marginTop: 6 }}>
            <span style={{ fontSize: "1rem", color: C.dim }}>BOOST</span>
            <div style={{ flex: 1, height: 8, background: "#252530" }}>
              <div style={{ width: `${Math.round(Math.max(0, Math.min(1, hud.boost)) * 100)}%`, height: "100%", background: C.gold, opacity: hud.boosting ? 1 : 0.8 }} />
            </div>
          </div>
        </div>
        {hud.airTime > 0.3 && (
          <div className="pixel-corners" style={{ ...panel, padding: "0.1rem 0.7rem", fontFamily: FONT_H, fontSize: "1.3rem", color: C.glow }}>
            AIR {hud.airTime.toFixed(1)}s
          </div>
        )}
      </div>

      {lap && (
        <div
          className="pixel-corners"
          style={{
            ...panel,
            position: "absolute",
            top: 56,
            left: 12,
            padding: narrow ? "0.1rem 0.5rem" : "0.15rem 0.9rem",
            maxWidth: "calc(100vw - 24px)",
            fontFamily: FONT_H,
            fontSize: narrow ? "1rem" : "1.3rem",
            letterSpacing: "0.06em",
            whiteSpace: "nowrap",
          }}
        >
          LAP {lap.lap} <span style={{ color: C.dim }}>·</span> {formatLap(lap.currentLapTime)}{" "}
          <span style={{ color: C.dim }}>·</span> <span style={{ color: C.gold }}>BEST {formatLap(lap.bestLapTime)}</span>
        </div>
      )}

      {wrongWay && (
        <div
          role="alert"
          style={{
            position: "absolute",
            left: "50%",
            top: "24%",
            transform: "translateX(-50%)",
            padding: "0.2rem 1.4rem",
            fontFamily: FONT_H,
            fontSize: "2.6rem",
            letterSpacing: "0.14em",
            color: "#fff",
            background: "rgba(179,49,44,0.88)",
            border: "3px solid #FF6B5E",
            textShadow: "0 2px 0 #000",
            animation: "pgBlink 0.7s steps(2, jump-none) infinite",
          }}
        >
          WRONG WAY
        </div>
      )}
      <style>{"@keyframes pgBlink{0%{opacity:1}100%{opacity:.45}}"}</style>

      {showHint && !touch && (
        <div
          style={{
            position: "absolute",
            left: "50%",
            // below the lap pill (top 56): at ~1024 px the centred hint used to run into it
            top: 100,
            transform: "translateX(-50%)",
            fontSize: "1.2rem",
            color: C.dim,
            textShadow: "0 1px 0 #000",
            whiteSpace: "nowrap",
          }}
        >
          WASD move | Space drift | Shift boost | E ride | Esc pause
        </div>
      )}

      {/* on touch screens the interact button itself shows the prompt */}
      {hud.interactPrompt && !touch && (
        <div
          className="pixel-corners"
          style={{
            ...panel,
            position: "absolute",
            left: "50%",
            bottom: touch ? 190 : 56,
            transform: "translateX(-50%)",
            padding: "0.3rem 1rem",
            fontFamily: FONT_H,
            fontSize: "1.5rem",
            letterSpacing: "0.06em",
            border: `2px solid ${C.grass}`,
          }}
        >
          {hud.interactPrompt}
        </div>
      )}
    </div>
  );
}
