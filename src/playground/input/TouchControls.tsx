import { useCallback, useEffect, useRef, useState } from "react";
import type { CSSProperties, MouseEvent as RMouseEvent, PointerEvent as RPointerEvent } from "react";
import type { TouchState } from "./input";

export interface TouchControlsProps {
  enabled: boolean;
  /** Interact prompt text, or null to hide the interact button. */
  prompt: string | null;
  /** Label of the second action button. */
  actionLabel?: string;
  /** Show the BOOST button (only while riding the bike). */
  showBoost?: boolean;
  onChange: (state: TouchState) => void;
}

const BASE = 120;
const THUMB = 52;
const LOOK_SENS = 0.005;

const OBSIDIAN = "rgba(13,13,18,0.7)";
const GRASS = "#78B04A";
const TEXT = "#F0EAD6";
const FONT = "'Jersey10', 'VT323', monospace";

/** Pixel-corner look using clip-path steps. */
const pixelClip =
  "polygon(0 4px,4px 4px,4px 0,calc(100% - 4px) 0,calc(100% - 4px) 4px,100% 4px,100% calc(100% - 4px),calc(100% - 4px) calc(100% - 4px),calc(100% - 4px) 100%,4px 100%,4px calc(100% - 4px),0 calc(100% - 4px))";

/** Pointer capture can throw for a pointer that already ended (fast taps); capture is only a nicety. */
const capture = (e: { currentTarget: Element; pointerId: number }) => {
  try {
    e.currentTarget.setPointerCapture?.(e.pointerId);
  } catch {
    /* ignore */
  }
};

const btnStyle = (active: boolean, size: number): CSSProperties => ({
  width: size,
  height: size,
  background: active ? "rgba(120,176,74,0.55)" : OBSIDIAN,
  border: `2px solid ${GRASS}`,
  boxShadow: `inset 0 0 0 2px rgba(13,13,18,0.9)`,
  clipPath: pixelClip,
  color: TEXT,
  fontFamily: FONT,
  fontSize: 17,
  letterSpacing: 0.5,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  textAlign: "center",
  lineHeight: 1,
  userSelect: "none",
  WebkitUserSelect: "none",
  touchAction: "none",
  pointerEvents: "auto",
  padding: 0,
  cursor: "pointer",
});

export default function TouchControls({ enabled, prompt, actionLabel = "DRIFT", showBoost = true, onChange }: TouchControlsProps) {
  const st = useRef<TouchState>({
    steer: 0, throttle: 0, boost: false, handbrake: false, jump: false,
    interact: false, pause: false, lookX: 0, lookY: 0,
  });
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const [thumb, setThumb] = useState({ x: 0, y: 0 });
  const sprinting = !showBoost && Math.hypot(thumb.x, thumb.y) >= 0.92 * (BASE / 2);
  const [held, setHeld] = useState({ boost: false, action: false });
  const joyId = useRef<number | null>(null);
  const joyOrigin = useRef({ x: 0, y: 0 });
  const lookId = useRef<number | null>(null);
  const lookLast = useRef({ x: 0, y: 0 });

  const emit = useCallback((edges?: Partial<TouchState>) => {
    const s = st.current;
    onChangeRef.current({ ...s, interact: false, pause: false, lookX: 0, lookY: 0, ...edges });
  }, []);

  // Release everything on unmount / disable.
  useEffect(() => {
    if (enabled) return;
    const s = st.current;
    s.steer = s.throttle = 0;
    s.boost = s.handbrake = s.jump = false;
    onChangeRef.current({ ...s, interact: false, pause: false, lookX: 0, lookY: 0 });
  }, [enabled]);

  const joyMove = (e: RPointerEvent) => {
    const dx = e.clientX - joyOrigin.current.x;
    const dy = e.clientY - joyOrigin.current.y;
    const max = BASE / 2;
    const len = Math.hypot(dx, dy);
    const k = len > max ? max / len : 1;
    const x = dx * k;
    const y = dy * k;
    setThumb({ x, y });
    st.current.steer = x / max;
    st.current.throttle = -y / max;
    emit();
  };

  const joyDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (joyId.current !== null) return;
    joyId.current = e.pointerId;
    capture(e);
    const r = e.currentTarget.getBoundingClientRect();
    joyOrigin.current = { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    joyMove(e);
  };
  const joyUp = (e: RPointerEvent) => {
    if (e.pointerId !== joyId.current) return;
    joyId.current = null;
    setThumb({ x: 0, y: 0 });
    st.current.steer = 0;
    st.current.throttle = 0;
    emit();
  };

  const hold = (key: "boost" | "action", down: boolean) => {
    if (key === "boost") st.current.boost = down;
    else {
      st.current.handbrake = down;
      st.current.jump = down;
    }
    setHeld((h) => ({ ...h, [key]: down }));
    emit();
  };
  // Hiding BOOST mid-press (dismount) would leave it held: release it.
  useEffect(() => {
    if (!showBoost && st.current.boost) hold("boost", false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showBoost]);

  const holdProps = (key: "boost" | "action") => ({
    onPointerDown: (e: RPointerEvent<HTMLElement>) => {
      e.stopPropagation();
      capture(e);
      hold(key, true);
    },
    onPointerUp: () => hold(key, false),
    onPointerCancel: () => hold(key, false),
    onContextMenu: (e: RMouseEvent) => e.preventDefault(),
  });

  const lookDown = (e: RPointerEvent<HTMLDivElement>) => {
    if (lookId.current !== null) return;
    lookId.current = e.pointerId;
    capture(e);
    lookLast.current = { x: e.clientX, y: e.clientY };
  };
  const lookMove = (e: RPointerEvent) => {
    if (e.pointerId !== lookId.current) return;
    const dx = e.clientX - lookLast.current.x;
    const dy = e.clientY - lookLast.current.y;
    lookLast.current = { x: e.clientX, y: e.clientY };
    emit({ lookX: dx * LOOK_SENS, lookY: dy * LOOK_SENS });
  };
  const lookUp = (e: RPointerEvent) => {
    if (e.pointerId === lookId.current) lookId.current = null;
  };

  if (!enabled) return null;

  return (
    <div
      style={{ position: "fixed", inset: 0, zIndex: 40, pointerEvents: "none", touchAction: "none" }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* Look area: right half */}
      <div
        style={{ position: "absolute", top: 0, right: 0, bottom: 0, width: "50%", pointerEvents: "auto", touchAction: "none" }}
        onPointerDown={lookDown}
        onPointerMove={lookMove}
        onPointerUp={lookUp}
        onPointerCancel={lookUp}
      />

      {/* Joystick */}
      <div
        style={{
          position: "absolute",
          left: 24,
          bottom: 28,
          width: BASE,
          height: BASE,
          background: OBSIDIAN,
          border: `2px solid ${GRASS}`,
          clipPath: pixelClip,
          pointerEvents: "auto",
          touchAction: "none",
        }}
        onPointerDown={joyDown}
        onPointerMove={(e) => e.pointerId === joyId.current && joyMove(e)}
        onPointerUp={joyUp}
        onPointerCancel={joyUp}
      >
        <div
          style={{
            position: "absolute",
            left: BASE / 2 - THUMB / 2 + thumb.x - 2,
            top: BASE / 2 - THUMB / 2 + thumb.y - 2,
            width: THUMB,
            height: THUMB,
            // on foot, a full push sprints (input.ts SPRINT_PUSH): tint the thumb like BOOST
            background: sprinting ? "rgba(78,205,196,0.75)" : "rgba(120,176,74,0.65)",
            border: `2px solid ${sprinting ? "#4ECDC4" : TEXT}`,
            clipPath: pixelClip,
            pointerEvents: "none",
          }}
        />
      </div>

      {/* Buttons */}
      <div style={{ position: "absolute", right: 20, bottom: 28, display: "flex", flexDirection: "column", alignItems: "flex-end", gap: 12 }}>
        {prompt !== null && (
          <button
            type="button"
            aria-label={prompt}
            style={{ ...btnStyle(false, 76), borderColor: "#F5C542", fontSize: 17, padding: 6 }}
            onPointerDown={(e) => {
              e.stopPropagation();
              emit({ interact: true });
            }}
          >
            {prompt}
          </button>
        )}
        <div style={{ display: "flex", gap: 12 }}>
          <button type="button" style={btnStyle(held.action, 72)} {...holdProps("action")}>
            {actionLabel}
          </button>
          {showBoost && (
            <button type="button" style={{ ...btnStyle(held.boost, 72), borderColor: "#4ECDC4" }} {...holdProps("boost")}>
              BOOST
            </button>
          )}
        </div>
      </div>

      {/* Pause */}
      <button
        type="button"
        aria-label="Pause"
        style={{ ...btnStyle(false, 44), position: "absolute", top: 14, right: 14, fontSize: 22 }}
        onPointerDown={(e) => {
          e.stopPropagation();
          emit({ pause: true });
        }}
      >
        {/* two drawn bars: the U+23F8 glyph renders as a colour emoji on iOS */}
        <span style={{ display: "flex", gap: 5 }}>
          <span style={{ width: 5, height: 16, background: "currentColor" }} />
          <span style={{ width: 5, height: 16, background: "currentColor" }} />
        </span>
      </button>
    </div>
  );
}
