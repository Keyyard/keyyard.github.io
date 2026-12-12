import { useHud } from "../../playground/core";
import type { EngineSound } from "../../playground/audio";
import { C, FONT_B, FONT_H, pixelButton } from "./ui";

export interface LoadingScreenProps {
  engine: EngineSound;
  /** Called when the touch "TAP TO START" button is pressed. */
  onStart?: () => void;
}

export default function LoadingScreen({ engine, onStart }: LoadingScreenProps) {
  const hud = useHud();
  const pct = Math.round(Math.min(1, Math.max(0, hud.loadingProgress)) * 100);
  const touch = hud.settings.showTouch;
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 50,
        background: C.obsidian,
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        justifyContent: "center",
        gap: "1.2rem",
        padding: "1rem",
      }}
    >
      <div style={{ fontFamily: FONT_H, fontSize: "2.4rem", color: C.grass, letterSpacing: "0.1em" }}>
        {hud.loadingLabel || "LOADING WORLD..."}
      </div>
      <div
        className="pixel-corners"
        style={{ width: "min(320px, 80vw)", height: 18, background: C.coal, border: `2px solid ${C.border}`, padding: 2 }}
      >
        <div style={{ width: `${pct}%`, height: "100%", background: C.grass, transition: "width 0.2s steps(6)" }} />
      </div>
      <div style={{ fontFamily: FONT_B, fontSize: "1.2rem", color: C.dim, textAlign: "center", maxWidth: 440 }}>
        {touch
          ? "Left stick to move, buttons to drift, boost and ride."
          : "WASD move  |  Space drift  |  Shift boost  |  E ride  |  Esc pause"}
      </div>
      {touch && (
        <button
          type="button"
          style={{ ...pixelButton(C.gold), width: "auto", padding: "0.5rem 1.6rem" }}
          onClick={() => {
            engine.start();
            onStart?.();
          }}
        >
          TAP TO START
        </button>
      )}
    </div>
  );
}
