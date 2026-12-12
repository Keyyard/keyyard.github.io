export interface EngineSoundState {
  /** 0..1 */
  rpm: number;
  /** 0..1 */
  throttle: number;
  boosting: boolean;
  /** m/s (absolute value used). */
  speed: number;
  /** false ducks the engine fully (walk mode). */
  active: boolean;
}

const MASTER_MAX = 0.35;
/** Fade for pause / tab hide (s): the output reaches silence within this, then the context suspends. */
const SILENCE_FADE = 0.08;
const SUSPEND_DELAY_MS = 110;

type Ctx = AudioContext;

/**
 * Synthesized hover-bike engine plus one-shot effects (landing, wall hit,
 * mount, boost) and a wall-scrape loop. Safe on SSR and without Web Audio.
 *
 * Output chain: everything -> master (mute) -> gate (pause / hidden tab) -> speakers.
 * While paused or the tab is hidden the gate fades to 0 and the AudioContext
 * is suspended, so no loop keeps playing.
 */
export class EngineSound {
  private ctx: Ctx | null = null;
  private failed = false;
  private muted = false;
  private paused = false;
  private hidden = false;
  private silent = false;
  private suspendTimer: ReturnType<typeof setTimeout> | null = null;
  private visListener: (() => void) | null = null;
  private state: EngineSoundState = { rpm: 0, throttle: 0, boosting: false, speed: 0, active: false };
  private scrape = 0;

  private master: GainNode | null = null;
  private gate: GainNode | null = null;
  private engineGain: GainNode | null = null;
  private saw: OscillatorNode | null = null;
  private square: OscillatorNode | null = null;
  private lowpass: BiquadFilterNode | null = null;
  private whineFilter: BiquadFilterNode | null = null;
  private whineGain: GainNode | null = null;
  private boostFilter: BiquadFilterNode | null = null;
  private boostGain: GainNode | null = null;
  private scrapeLo: BiquadFilterNode | null = null;
  private scrapeHi: BiquadFilterNode | null = null;
  private scrapeGain: GainNode | null = null;
  private noiseBuf: AudioBuffer | null = null;
  private noiseSources: AudioBufferSourceNode[] = [];

  /** Create (or resume) the audio graph. Call from a user gesture. Stays silent while paused / hidden. */
  start(): void {
    if (this.failed) return;
    try {
      if (!this.ctx) {
        if (typeof window === "undefined") return;
        const w = window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
        const Ctor = w.AudioContext ?? w.webkitAudioContext;
        if (!Ctor) {
          this.failed = true;
          return;
        }
        this.ctx = new Ctor();
        this.build(this.ctx);
        this.watchVisibility();
        if (this.silent) {
          this.gate?.gain.setValueAtTime(0, this.ctx.currentTime);
          this.scheduleSuspend();
        }
      }
      if (!this.silent && this.ctx.state === "suspended") void this.ctx.resume().catch(() => undefined);
      this.apply(true);
    } catch {
      this.failed = true;
    }
  }

  setState(s: Partial<EngineSoundState>): void {
    Object.assign(this.state, s);
    this.apply(false);
  }

  setMuted(b: boolean): void {
    this.muted = b;
    if (!this.ctx || !this.master) return;
    try {
      this.master.gain.setTargetAtTime(b ? 0 : MASTER_MAX, this.ctx.currentTime, 0.05);
    } catch {
      /* ignore */
    }
  }

  /**
   * Pause gate: true fades every sound (engine, loops, one-shots) to silence
   * within ~0.1 s and suspends the AudioContext; false resumes. Independent of
   * mute. Call with the game's pause / loading / editor state; the tab being
   * hidden is handled internally.
   */
  setPaused(b: boolean): void {
    if (this.paused === b) return;
    this.paused = b;
    this.updateSilence();
  }

  /** True while the pause gate or a hidden tab keeps the output silent. */
  isSilent(): boolean {
    return this.silent;
  }

  /** Sustained wall-scrape loop level 0..1 (0 = off). */
  setScrape(intensity: number): void {
    const i = Math.max(0, Math.min(1, intensity));
    if (Math.abs(i - this.scrape) < 0.01 && !(i === 0 && this.scrape !== 0)) return;
    this.scrape = i;
    const ctx = this.ctx;
    if (!ctx || !this.scrapeGain || !this.scrapeLo || !this.scrapeHi) return;
    try {
      const t = ctx.currentTime;
      this.scrapeGain.gain.setTargetAtTime(i * 0.32, t, i > 0 ? 0.03 : 0.06);
      this.scrapeLo.frequency.setTargetAtTime(900 + i * 900, t, 0.05);
      this.scrapeHi.frequency.setTargetAtTime(2600 + i * 1600, t, 0.05);
    } catch {
      /* ignore */
    }
  }

  /** Metallic wall-hit thud, intensity 0..1 (impact speed). */
  playHit(intensity: number): void {
    const i = Math.max(0, Math.min(1, intensity));
    if (i < 0.03) return;
    this.oneShot((ctx, out, t) => {
      // body knock: low sine with a fast pitch drop
      const knock = ctx.createOscillator();
      knock.type = "sine";
      knock.frequency.setValueAtTime(150 + i * 40, t);
      knock.frequency.exponentialRampToValueAtTime(45, t + 0.22);
      const kg = ctx.createGain();
      kg.gain.setValueAtTime(0.0001, t);
      kg.gain.exponentialRampToValueAtTime(0.35 + i * 0.55, t + 0.006);
      kg.gain.exponentialRampToValueAtTime(0.0001, t + 0.28);
      knock.connect(kg).connect(out);
      knock.start(t);
      knock.stop(t + 0.32);
      // crunch: short noise burst through a bandpass (audible on small speakers)
      this.burst(ctx, out, t, 0.1 + i * 0.12, "bandpass", 900 + i * 1500, 1.1, 0.25 + i * 0.6);
      // metallic ring: two inharmonic partials, quick decay
      const ring = ctx.createBiquadFilter();
      ring.type = "bandpass";
      ring.frequency.value = 1400;
      ring.Q.value = 0.8;
      const rg = ctx.createGain();
      rg.gain.setValueAtTime(0.0001, t);
      rg.gain.exponentialRampToValueAtTime(0.05 + i * 0.12, t + 0.004);
      rg.gain.exponentialRampToValueAtTime(0.0001, t + 0.18 + i * 0.2);
      ring.connect(rg).connect(out);
      for (const f of [523, 1187]) {
        const o = ctx.createOscillator();
        o.type = "square";
        o.frequency.setValueAtTime(f * (1 + i * 0.05), t);
        o.connect(ring);
        o.start(t);
        o.stop(t + 0.45);
      }
    });
  }

  /** Landing thud, intensity 0..1. */
  playLand(intensity: number): void {
    const i = Math.max(0, Math.min(1, intensity));
    if (i < 0.05) return;
    this.oneShot((ctx, out, t) => {
      const osc = ctx.createOscillator();
      osc.type = "sine";
      osc.frequency.setValueAtTime(120, t);
      osc.frequency.exponentialRampToValueAtTime(40, t + 0.25);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25 + i * 0.6, t + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
      osc.connect(g).connect(out);
      osc.start(t);
      osc.stop(t + 0.35);
      // upper "thump" so the landing carries on laptop / phone speakers
      const th = ctx.createOscillator();
      th.type = "triangle";
      th.frequency.setValueAtTime(240, t);
      th.frequency.exponentialRampToValueAtTime(90, t + 0.12);
      const tg = ctx.createGain();
      tg.gain.setValueAtTime(0.0001, t);
      tg.gain.exponentialRampToValueAtTime(0.12 + i * 0.25, t + 0.008);
      tg.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
      th.connect(tg).connect(out);
      th.start(t);
      th.stop(t + 0.2);
      this.burst(ctx, out, t, 0.18, "lowpass", 900, 0.7, 0.15 + i * 0.35);
    });
  }

  playMount(): void {
    this.oneShot((ctx, out, t) => this.blip(ctx, out, t, [220, 330], 0.12, 0.25));
  }

  playDismount(): void {
    this.oneShot((ctx, out, t) => this.blip(ctx, out, t, [330, 200], 0.12, 0.25));
  }

  playBoostStart(): void {
    this.oneShot((ctx, out, t) => {
      const osc = ctx.createOscillator();
      osc.type = "sawtooth";
      osc.frequency.setValueAtTime(140, t);
      osc.frequency.exponentialRampToValueAtTime(700, t + 0.35);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.18, t + 0.05);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 0.45);
      osc.connect(g).connect(out);
      osc.start(t);
      osc.stop(t + 0.5);
      this.burst(ctx, out, t, 0.4, "lowpass", 2500, 0.7, 0.3);
    });
  }

  dispose(): void {
    const ctx = this.ctx;
    this.ctx = null;
    this.failed = true;
    if (this.suspendTimer !== null) clearTimeout(this.suspendTimer);
    this.suspendTimer = null;
    if (this.visListener && typeof document !== "undefined") document.removeEventListener("visibilitychange", this.visListener);
    this.visListener = null;
    if (!ctx) return;
    try {
      this.gate?.gain.setValueAtTime(0, ctx.currentTime);
      for (const n of [this.saw, this.square, ...this.noiseSources]) {
        try {
          n?.stop();
        } catch {
          /* already stopped */
        }
      }
      void ctx.close().catch(() => undefined);
    } catch {
      /* ignore */
    }
    this.master = this.gate = this.engineGain = this.saw = this.square = null;
    this.lowpass = this.whineFilter = this.whineGain = this.boostFilter = this.boostGain = null;
    this.scrapeLo = this.scrapeHi = this.scrapeGain = null;
    this.noiseSources = [];
  }

  // ─── internals ──────────────────────────────────────────────

  private watchVisibility() {
    if (typeof document === "undefined" || this.visListener) return;
    this.visListener = () => {
      this.hidden = document.hidden;
      this.updateSilence();
    };
    document.addEventListener("visibilitychange", this.visListener);
    this.hidden = document.hidden;
    this.silent = this.paused || this.hidden;
  }

  private updateSilence() {
    const silent = this.paused || this.hidden;
    if (silent === this.silent) return;
    this.silent = silent;
    const ctx = this.ctx;
    if (!ctx || !this.gate) return;
    try {
      const t = ctx.currentTime;
      const g = this.gate.gain;
      g.cancelScheduledValues(t);
      g.setValueAtTime(g.value, t);
      if (silent) {
        g.linearRampToValueAtTime(0, t + SILENCE_FADE);
        this.scheduleSuspend();
      } else {
        if (this.suspendTimer !== null) clearTimeout(this.suspendTimer);
        this.suspendTimer = null;
        if (ctx.state === "suspended") void ctx.resume().catch(() => undefined);
        g.linearRampToValueAtTime(1, t + SILENCE_FADE);
      }
    } catch {
      /* ignore */
    }
  }

  private scheduleSuspend() {
    if (this.suspendTimer !== null) clearTimeout(this.suspendTimer);
    this.suspendTimer = setTimeout(() => {
      this.suspendTimer = null;
      const ctx = this.ctx;
      if (ctx && this.silent && ctx.state === "running") void ctx.suspend().catch(() => undefined);
    }, SUSPEND_DELAY_MS);
  }

  private build(ctx: Ctx) {
    const gate = ctx.createGain();
    gate.gain.value = 1;
    gate.connect(ctx.destination);
    this.gate = gate;
    const master = ctx.createGain();
    master.gain.value = this.muted ? 0 : MASTER_MAX;
    master.connect(gate);
    this.master = master;

    // Engine: saw + square(-1 octave) -> lowpass -> gain
    const engineGain = ctx.createGain();
    engineGain.gain.value = 0;
    const lowpass = ctx.createBiquadFilter();
    lowpass.type = "lowpass";
    lowpass.frequency.value = 400;
    lowpass.Q.value = 1.2;
    const saw = ctx.createOscillator();
    saw.type = "sawtooth";
    saw.frequency.value = 70;
    const square = ctx.createOscillator();
    square.type = "square";
    square.frequency.value = 35;
    const sqGain = ctx.createGain();
    sqGain.gain.value = 0.5;
    saw.connect(lowpass);
    square.connect(sqGain).connect(lowpass);
    lowpass.connect(engineGain).connect(master);
    saw.start();
    square.start();

    // 2 s looping white noise
    const len = Math.floor(ctx.sampleRate * 2);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.noiseBuf = buf;

    // Hover whine
    const whineFilter = ctx.createBiquadFilter();
    whineFilter.type = "bandpass";
    whineFilter.frequency.value = 600;
    whineFilter.Q.value = 6;
    const whineGain = ctx.createGain();
    whineGain.gain.value = 0;
    const n1 = this.noiseSource(ctx);
    n1.connect(whineFilter).connect(whineGain).connect(master);

    // Boost layer
    const boostFilter = ctx.createBiquadFilter();
    boostFilter.type = "highpass";
    boostFilter.frequency.value = 800;
    const boostGain = ctx.createGain();
    boostGain.gain.value = 0;
    const n2 = this.noiseSource(ctx);
    n2.connect(boostFilter).connect(boostGain).connect(master);

    // Wall scrape: noise through two resonant bands (grind + screech)
    const scrapeGain = ctx.createGain();
    scrapeGain.gain.value = 0;
    const scrapeLo = ctx.createBiquadFilter();
    scrapeLo.type = "bandpass";
    scrapeLo.frequency.value = 900;
    scrapeLo.Q.value = 3;
    const scrapeHi = ctx.createBiquadFilter();
    scrapeHi.type = "bandpass";
    scrapeHi.frequency.value = 2600;
    scrapeHi.Q.value = 6;
    const hiGain = ctx.createGain();
    hiGain.gain.value = 0.6;
    const n3 = this.noiseSource(ctx);
    n3.connect(scrapeLo).connect(scrapeGain);
    n3.connect(scrapeHi).connect(hiGain).connect(scrapeGain);
    scrapeGain.connect(master);

    this.engineGain = engineGain;
    this.saw = saw;
    this.square = square;
    this.lowpass = lowpass;
    this.whineFilter = whineFilter;
    this.whineGain = whineGain;
    this.boostFilter = boostFilter;
    this.boostGain = boostGain;
    this.scrapeLo = scrapeLo;
    this.scrapeHi = scrapeHi;
    this.scrapeGain = scrapeGain;
  }

  private noiseSource(ctx: Ctx): AudioBufferSourceNode {
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    // decorrelate the loops that share the buffer
    src.start(0, Math.random() * 1.9);
    this.noiseSources.push(src);
    return src;
  }

  private apply(immediate: boolean): void {
    const ctx = this.ctx;
    if (!ctx || !this.engineGain || !this.saw || !this.square || !this.lowpass) return;
    try {
      const s = this.state;
      const t = ctx.currentTime;
      const tc = immediate ? 0.01 : 0.08;
      const rpm = Math.max(0, Math.min(1, s.rpm));
      const thr = Math.max(0, Math.min(1, s.throttle));
      const spd = Math.min(1.5, Math.abs(s.speed) / 28);
      const on = s.active ? 1 : 0;

      const f = 70 + rpm * 220;
      this.saw.frequency.setTargetAtTime(f, t, 0.06);
      this.square.frequency.setTargetAtTime(f * 0.5, t, 0.06);
      this.lowpass.frequency.setTargetAtTime(400 + rpm * 2200, t, 0.08);
      this.engineGain.gain.setTargetAtTime(on * (0.12 + thr * 0.2 + rpm * 0.08), t, tc + 0.04);

      this.whineFilter?.frequency.setTargetAtTime(600 + Math.abs(s.speed) * 40, t, 0.1);
      this.whineGain?.gain.setTargetAtTime(on * Math.min(0.35, spd * 0.3), t, 0.12);

      const boosting = s.boosting && s.active;
      this.boostGain?.gain.setTargetAtTime(boosting ? 0.35 : 0, t, boosting ? 0.05 : 0.15);
      this.boostFilter?.frequency.setTargetAtTime(boosting ? 2400 : 600, t, boosting ? 0.25 : 0.1);
    } catch {
      /* ignore */
    }
  }

  private oneShot(fn: (ctx: Ctx, out: AudioNode, t: number) => void): void {
    if (!this.ctx || !this.master || this.silent) return;
    try {
      fn(this.ctx, this.master, this.ctx.currentTime);
    } catch {
      /* ignore */
    }
  }

  private burst(ctx: Ctx, out: AudioNode, t: number, dur: number, type: BiquadFilterNode["type"], freq: number, q: number, vol: number) {
    if (!this.noiseBuf) return;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(out);
    src.start(t, Math.random() * 1.5);
    src.stop(t + dur + 0.05);
  }

  private blip(ctx: Ctx, out: AudioNode, t: number, freqs: [number, number], dur: number, vol: number) {
    const osc = ctx.createOscillator();
    osc.type = "square";
    osc.frequency.setValueAtTime(freqs[0], t);
    osc.frequency.setValueAtTime(freqs[1], t + dur);
    const g = ctx.createGain();
    g.gain.setValueAtTime(vol * 0.4, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur * 2);
    osc.connect(g).connect(out);
    osc.start(t);
    osc.stop(t + dur * 2 + 0.02);
  }
}
