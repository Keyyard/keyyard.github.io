import { emptyInput } from "../core";
import type { InputState } from "../core";

export interface TouchState {
  steer: number;
  throttle: number;
  boost: boolean;
  handbrake: boolean;
  jump: boolean;
  /** Edge: set true once per press; consumed by the manager. */
  interact: boolean;
  /** Edge. */
  pause: boolean;
  /** Radian deltas accumulated since last report. */
  lookX: number;
  lookY: number;
}

const LOOK_SENS = 0.0025;
const DEADZONE = 0.15;

const GAME_KEYS = new Set([
  "KeyW", "KeyS", "KeyA", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight",
  "Space", "ShiftLeft", "ShiftRight", "KeyE", "Enter", "Escape", "KeyM",
]);

const L = (f: unknown) => f as (e: Event) => void;

type Target = HTMLElement | Window;

/** Joystick deflection (0..1) that counts as a full push for sprinting on foot. */
const SPRINT_PUSH = 0.92;

/** Keyboard, mouse, gamepad and touch merged into one reusable InputState. */
export class InputManager {
  private readonly state: InputState = emptyInput();
  private readonly down = new Set<string>();
  private target: Target | null = null;
  private touch: Partial<TouchState> | null = null;
  private touchInteract = false;
  private touchPause = false;
  private touchLookX = 0;
  private touchLookY = 0;
  private interactEdge = false;
  private pauseEdge = false;
  private muteEdge = false;
  private mouseLookX = 0;
  private mouseLookY = 0;
  private dragging = false;
  private lastX = 0;
  private lastY = 0;
  private padInteract = false;
  private padPause = false;
  private lockEl: Element | null = null;

  attach(target: HTMLElement | Window): void {
    if (this.target) this.detach();
    this.target = target;
    const t = target as EventTarget;
    t.addEventListener("keydown", L(this.onKeyDown));
    t.addEventListener("keyup", L(this.onKeyUp));
    t.addEventListener("mousedown", L(this.onMouseDown));
    t.addEventListener("mousemove", L(this.onMouseMove));
    if (typeof window !== "undefined") {
      window.addEventListener("mouseup", L(this.onMouseUp));
      window.addEventListener("blur", L(this.onBlur));
    }
  }

  detach(): void {
    const t = this.target as EventTarget | null;
    if (t) {
      t.removeEventListener("keydown", L(this.onKeyDown));
      t.removeEventListener("keyup", L(this.onKeyUp));
      t.removeEventListener("mousedown", L(this.onMouseDown));
      t.removeEventListener("mousemove", L(this.onMouseMove));
    }
    if (typeof window !== "undefined") {
      window.removeEventListener("mouseup", L(this.onMouseUp));
      window.removeEventListener("blur", L(this.onBlur));
    }
    this.target = null;
    this.down.clear();
    this.dragging = false;
  }

  setTouch(partial: Partial<TouchState> | null): void {
    if (!partial) {
      this.touch = null;
      return;
    }
    this.touch = { ...this.touch, ...partial };
    if (partial.interact) this.touchInteract = true;
    if (partial.pause) this.touchPause = true;
    if (partial.lookX) this.touchLookX += partial.lookX;
    if (partial.lookY) this.touchLookY += partial.lookY;
  }

  requestPointerLock(el: HTMLElement): void {
    if (typeof document === "undefined") return;
    try {
      this.lockEl = el;
      const r = el.requestPointerLock?.() as unknown as Promise<void> | undefined;
      if (r && typeof r.catch === "function") r.catch(() => undefined);
    } catch {
      /* ignore */
    }
  }

  exitPointerLock(): void {
    if (typeof document === "undefined") return;
    try {
      if (document.pointerLockElement) document.exitPointerLock();
    } catch {
      /* ignore */
    }
    this.lockEl = null;
  }

  poll(_dt: number): InputState {
    void _dt;
    const s = this.state;
    const k = this.down;
    const axis = (neg: string[], pos: string[]) => {
      let v = 0;
      for (const c of pos) if (k.has(c)) v += 1;
      for (const c of neg) if (k.has(c)) v -= 1;
      return v > 1 ? 1 : v < -1 ? -1 : v;
    };
    let throttle = axis(["KeyS", "ArrowDown"], ["KeyW", "ArrowUp"]);
    let steer = axis(["KeyA", "ArrowLeft"], ["KeyD", "ArrowRight"]);
    const shift = k.has("ShiftLeft") || k.has("ShiftRight");
    let space = k.has("Space");
    let boost = shift;
    let fullPush = false;
    let lookX = this.mouseLookX;
    let lookY = this.mouseLookY;
    this.mouseLookX = 0;
    this.mouseLookY = 0;
    let interact = this.interactEdge;
    let pause = this.pauseEdge;
    const mute = this.muteEdge;
    this.interactEdge = this.pauseEdge = this.muteEdge = false;

    // Gamepad
    if (typeof navigator !== "undefined" && typeof navigator.getGamepads === "function") {
      let pads: ArrayLike<Gamepad | null> | null = null;
      try {
        pads = navigator.getGamepads();
      } catch {
        pads = null;
      }
      const pad = pads ? Array.from(pads).find((p) => p && p.connected) : null;
      if (pad) {
        const dz = (v: number) => (Math.abs(v) < DEADZONE ? 0 : v);
        const lx = dz(pad.axes[0] ?? 0);
        const ly = dz(pad.axes[1] ?? 0);
        const rx = dz(pad.axes[2] ?? 0);
        const ry = dz(pad.axes[3] ?? 0);
        const btn = (i: number) => !!pad.buttons[i]?.pressed;
        const val = (i: number) => pad.buttons[i]?.value ?? 0;
        if (lx !== 0) steer = lx;
        const trig = val(7) - val(6);
        if (trig !== 0) throttle = trig;
        else if (ly !== 0) throttle = -ly;
        space = space || btn(0);
        boost = boost || btn(2);
        lookX += rx * 2.5 * (_dt > 0 ? _dt : 1 / 60);
        lookY += ry * 2.5 * (_dt > 0 ? _dt : 1 / 60);
        const y = btn(3);
        if (y && !this.padInteract) interact = true;
        this.padInteract = y;
        const st = btn(9);
        if (st && !this.padPause) pause = true;
        this.padPause = st;
      }
    }

    // Touch overrides when non-zero
    const t = this.touch;
    if (t) {
      if (t.steer) steer = t.steer;
      if (t.throttle) throttle = t.throttle;
      if (t.boost) boost = true;
      // Joystick pushed (nearly) to the rim sprints on foot; mobile has no BOOST button there.
      fullPush = Math.hypot(t.steer ?? 0, t.throttle ?? 0) >= SPRINT_PUSH;
      if (t.handbrake || t.jump) space = true;
    }
    if (this.touchInteract) interact = true;
    if (this.touchPause) pause = true;
    lookX += this.touchLookX;
    lookY += this.touchLookY;
    this.touchInteract = this.touchPause = false;
    this.touchLookX = this.touchLookY = 0;

    s.throttle = throttle;
    s.steer = steer;
    s.brake = throttle < 0;
    s.handbrake = space;
    s.jump = space;
    s.boost = boost;
    s.sprint = boost || fullPush;
    s.interact = interact;
    s.pause = pause;
    s.mute = mute;
    s.lookX = lookX;
    s.lookY = lookY;
    return s;
  }

  // ─── handlers ─────────────────────────────────────────────

  private onKeyDown = (e: KeyboardEvent) => {
    const code = e.code;
    if (!GAME_KEYS.has(code)) return;
    if (code === "Space" || code.startsWith("Arrow")) e.preventDefault?.();
    if (!this.down.has(code)) {
      if (code === "KeyE" || code === "Enter") this.interactEdge = true;
      else if (code === "Escape") this.pauseEdge = true;
      else if (code === "KeyM") this.muteEdge = true;
    }
    this.down.add(code);
  };

  private onKeyUp = (e: KeyboardEvent) => {
    this.down.delete(e.code);
  };

  private onBlur = () => {
    this.down.clear();
    this.dragging = false;
  };

  private onMouseDown = (e: MouseEvent) => {
    if (e.button !== 0) return;
    this.dragging = true;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
  };

  private onMouseUp = () => {
    this.dragging = false;
  };

  private onMouseMove = (e: MouseEvent) => {
    const locked = typeof document !== "undefined" && !!document.pointerLockElement;
    if (locked) {
      this.mouseLookX += (e.movementX || 0) * LOOK_SENS;
      this.mouseLookY += (e.movementY || 0) * LOOK_SENS;
    } else if (this.dragging) {
      this.mouseLookX += (e.clientX - this.lastX) * LOOK_SENS;
      this.mouseLookY += (e.clientY - this.lastY) * LOOK_SENS;
      this.lastX = e.clientX;
      this.lastY = e.clientY;
    }
  };
}
