import { useEffect, useMemo } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import { game, updateSettings, useHud, type Quality } from "../core";

/**
 * Picks render quality from the device and the frame rate it actually reaches.
 *
 * Tiers, best first. Each step down drops the most expensive thing that is left:
 *   3  high (shadows 2048, post FX, lamp lights) at up to 1.5x pixel ratio
 *   2  high at 1x
 *   1  low (no shadows / post FX / lamp lights) at 1x
 *   0  low at 0.75x
 *
 * The starting tier is guessed from the device (Intel laptop graphics stay on low). While qualityMode is "auto", the average
 * frame rate is sampled in windows of WINDOW seconds of play (paused, hidden or editor time
 * is ignored). Two slow windows in a row step down; several fast ones step back up. A tier
 * that had to be left twice is not tried again, so it never flip-flops.
 * In manual modes only the pixel ratio follows the chosen quality.
 */

interface Tier {
  quality: Quality;
  dpr: number;
}

const TIERS: Tier[] = [
  { quality: "low", dpr: 0.75 },
  { quality: "low", dpr: 1 },
  { quality: "high", dpr: 1 },
  { quality: "high", dpr: 1.5 },
];

const WINDOW = 2; // seconds per sample window
const SLOW_FPS = 45; // below this: a slow window
const FAST_FPS = 57; // above this: a fast window
const SLOW_WINDOWS = 2; // slow windows in a row before stepping down
const FAST_WINDOWS = 5; // fast windows in a row before stepping up
const SETTLE = 1; // windows ignored after a change (shader compiles, shadow map realloc)

/**
 * Device guess. Low-end GPUs, few cores or little memory start low; phones start at 1x.
 * `ceiling` is the best tier auto may climb to on this device.
 */
function guessTier(gl: WebGLRenderingContext | WebGL2RenderingContext): { tier: number; ceiling: number } {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const touch = navigator.maxTouchPoints > 0 && /Mobi|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
  let renderer = "";
  try {
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    renderer = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || "");
  } catch {
    /* some browsers hide it */
  }
  // Intel laptop graphics (HD, UHD, Iris, Xe) manage about 20 fps on high but 60 on low. Low runs
  // fast enough there to look like headroom, so also stop auto from climbing back up.
  if (/Intel.*(HD Graphics|Iris|Xe Graphics)/i.test(renderer)) return { tier: 1, ceiling: 1 };
  const weakGpu = /SwiftShader|llvmpipe|Software|Mali-[GT]?[0-9]{1,2}\b|Adreno \(TM\) [3-5]\d\d|PowerVR/i.test(renderer);
  const fewCores = (navigator.hardwareConcurrency || 8) <= 4;
  const lowMem = nav.deviceMemory !== undefined && nav.deviceMemory <= 4;
  if (weakGpu || (fewCores && lowMem)) return { tier: 1, ceiling: 3 };
  if (touch || fewCores || lowMem) return { tier: 2, ceiling: 3 };
  return { tier: 3, ceiling: 3 };
}

export default function AutoQuality() {
  const gl = useThree((s) => s.gl);
  const setDpr = useThree((s) => s.setDpr);
  const hud = useHud();
  const mode = hud.settings.qualityMode;

  const st = useMemo(
    () => ({ tier: -1, time: 0, frames: 0, slow: 0, fast: 0, settle: 0, leftCount: [0, 0, 0, 0], ceiling: 3 }),
    [],
  );

  const apply = (tier: number) => {
    st.tier = tier;
    st.slow = st.fast = 0;
    st.time = st.frames = 0;
    st.settle = SETTLE;
    const t = TIERS[tier];
    setDpr(Math.min(window.devicePixelRatio || 1, t.dpr));
    if (game.settings.quality !== t.quality) updateSettings({ quality: t.quality });
  };

  useEffect(() => {
    if (mode === "auto") {
      if (st.tier < 0) {
        const guess = guessTier(gl.getContext());
        st.ceiling = guess.ceiling;
        apply(guess.tier);
      } else {
        apply(st.tier);
      }
    } else {
      // manual: the chosen quality, pixel ratio to match
      setDpr(Math.min(window.devicePixelRatio || 1, mode === "high" ? 1.5 : 1));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode]);

  useFrame((_, dt) => {
    if (game.settings.qualityMode !== "auto" || st.tier < 0) return;
    const playing = (game.mode === "walk" || game.mode === "ride") && !document.hidden;
    // ignore pauses, tab switches and the long first frames after a change
    if (!playing || dt > 0.25) return;
    st.time += dt;
    st.frames++;
    if (st.time < WINDOW) return;
    const fps = st.frames / st.time;
    st.time = st.frames = 0;
    if (st.settle > 0) {
      st.settle--;
      return;
    }
    if (fps < SLOW_FPS) {
      st.fast = 0;
      if (++st.slow >= SLOW_WINDOWS && st.tier > 0) {
        if (++st.leftCount[st.tier] >= 2) st.ceiling = Math.min(st.ceiling, st.tier - 1);
        apply(st.tier - 1);
      }
    } else if (fps > FAST_FPS) {
      st.slow = 0;
      if (++st.fast >= FAST_WINDOWS && st.tier < st.ceiling) apply(st.tier + 1);
    } else {
      st.slow = st.fast = 0;
    }
  });

  return null;
}
