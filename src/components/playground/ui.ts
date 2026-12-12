import type { CSSProperties } from "react";

export const FONT_H = "'Jersey10', 'VT323', monospace";
export const FONT_B = "'VT323', monospace";
export const C = {
  obsidian: "#0D0D12",
  coal: "#1A1A1F",
  panel: "rgba(13,13,18,0.82)",
  border: "#3A3530",
  grass: "#78B04A",
  glow: "#A3D977",
  gold: "#F5C542",
  text: "#F0EAD6",
  dim: "#B8A88A",
  muted: "#7A6A55",
};

export const panel: CSSProperties = {
  background: C.panel,
  border: `2px solid ${C.border}`,
  color: C.text,
  fontFamily: FONT_B,
};

export const pixelButton = (accent: string = C.grass): CSSProperties => ({
  fontFamily: FONT_H,
  fontSize: "1.4rem",
  letterSpacing: "0.08em",
  color: C.text,
  background: C.coal,
  border: `2px solid ${accent}`,
  padding: "0.35rem 1rem",
  cursor: "pointer",
  textAlign: "center",
  textDecoration: "none",
  display: "block",
  width: "100%",
});
