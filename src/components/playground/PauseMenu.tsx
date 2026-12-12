import Link from "next/link";
import { game, setMode, updateSettings, useHud } from "../../playground/core";
import { requestRestart } from "../../playground/sim";
import { C, FONT_B, FONT_H, pixelButton } from "./ui";
import { TimeControls } from "./TimePanel";

export default function PauseMenu() {
  const hud = useHud();
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 40,
        background: "rgba(13,13,18,0.7)",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: 12,
      }}
    >
      <div
        className="pixel-corners"
        style={{
          width: "min(340px, 100%)",
          maxHeight: "100%",
          overflowY: "auto",
          background: C.obsidian,
          border: `2px solid ${C.grass}`,
          padding: "1.2rem",
          display: "flex",
          flexDirection: "column",
          gap: 10,
          color: C.text,
          fontFamily: FONT_B,
        }}
      >
        <div style={{ fontFamily: FONT_H, fontSize: "2.2rem", textAlign: "center", color: C.grass }}>PAUSED</div>
        <button type="button" style={pixelButton()} onClick={() => setMode(game.resumeMode)}>
          RESUME
        </button>
        <button type="button" style={pixelButton(C.gold)} onClick={() => requestRestart()}>
          RESTART
        </button>
        <button type="button" style={pixelButton(C.border)} onClick={() => updateSettings({ muted: !hud.settings.muted })}>
          SOUND: {hud.settings.muted ? "OFF" : "ON"}
        </button>
        <button
          type="button"
          style={pixelButton(C.border)}
          onClick={() => {
            const m = hud.settings.qualityMode;
            if (m === "auto") updateSettings({ qualityMode: "high", quality: "high" });
            else if (m === "high") updateSettings({ qualityMode: "low", quality: "low" });
            else updateSettings({ qualityMode: "auto" });
          }}
        >
          QUALITY: {hud.settings.qualityMode === "auto" ? `AUTO (${hud.settings.quality.toUpperCase()})` : hud.settings.qualityMode.toUpperCase()}
        </button>
        <div style={{ borderTop: `2px solid ${C.border}`, paddingTop: 8 }}>
          <div style={{ fontFamily: FONT_H, fontSize: "1.2rem", color: C.gold, marginBottom: 6, letterSpacing: "0.08em" }}>
            TIME OF DAY
          </div>
          <TimeControls />
        </div>
        <div style={{ fontSize: "1.1rem", color: C.dim, lineHeight: 1.15 }}>
          WASD / arrows: move<br />
          Space: drift (ride) / jump (walk)<br />
          Shift: boost / sprint<br />
          E or Enter: get on / off the bike<br />
          Mouse drag: look | M: mute | Esc: pause
        </div>
        <Link href="/" style={{ ...pixelButton(C.border), fontSize: "1.2rem" }}>
          BACK TO PORTFOLIO
        </Link>
      </div>
    </div>
  );
}
