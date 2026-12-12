import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Canvas, useThree } from "@react-three/fiber";
import type { Camera, Vector3 } from "three";
import {
  DEFAULT_SEED,
  WORLD_FILE_URL,
  game,
  notifyHud,
  setMode,
  updateSettings,
  loadSettings,
  useHud,
  type GameMode,
  type Marker,
} from "../../playground/core";
import { ChunkMeshes, deserializeWorld, loadWorldFile, type WorldData } from "../../playground/world";
import { BRIDGE, RAMPS, TUNNEL, generateWorld, getRoadPath } from "../../playground/worldgen";
import { DayNight, TimeController, loadTimeFlow } from "../../playground/env";
import { AutoQuality, BikeEffects, Clouds, Fireflies, LampLights, PostFX, SpeedLines } from "../../playground/fx";
import { BikeModel, PlayerModel, type BikeModelHandle, type PlayerModelHandle } from "../../playground/entities";
import { InputManager, TouchControls } from "../../playground/input";
import { EngineSound } from "../../playground/audio";
import { YearSigns, CareerZones } from "../../playground/career";
import { GameLoop, getLapInfo, getWrongWay } from "../../playground/sim";
import { experiences } from "../../data/experiences";
import Hud from "./Hud";
import CareerCard from "./CareerCard";
import LoadingScreen from "./LoadingScreen";
import PauseMenu from "./PauseMenu";

// eslint-disable-next-line no-undef -- inlined by Next at build time
const IS_DEV = process.env.NODE_ENV !== "production";

// The editor is a local-only dev tool (`npm run editor`). In production builds IS_DEV is the
// constant false, so these imports are dropped and the editor never ships to the live site.
const Editor = IS_DEV ? lazy(() => import("../../playground/editor")) : null;
const EditorScene = IS_DEV
  ? lazy(() => import("../../playground/editor").then((m) => ({ default: m.EditorScene })))
  : null;

/**
 * Model origin vs physics box centre. The bike box bottom hovers BIKE_TUNING.rideHeight (0.55)
 * above the road; -0.9 drops the pods to ~0.25 above it so the bike reads as hovering, not flying.
 * Steve's origin is his feet: -PLAYER_HALF_EXTENTS[1].
 */
const BIKE_MODEL_OFFSET_Y = -0.9;
const PLAYER_MODEL_OFFSET_Y = -0.9;

/** Exposes the R3F camera to code outside the Canvas (DayNight follow target in editor mode). */
function CameraTap({ target }: { target: { current: Camera | null } }) {
  const camera = useThree((s) => s.camera);
  const scene = useThree((s) => s.scene);
  const gl = useThree((s) => s.gl);
  const advance = useThree((s) => s.advance);
  useEffect(() => {
    target.current = camera;
    // dev-only debug handle for inspecting the scene / stepping frames from the console
    if (IS_DEV) (window as unknown as { __pgR3F?: object }).__pgR3F = { camera, scene, gl, advance };
  }, [camera, scene, gl, advance, target]);
  return null;
}

export default function PlaygroundApp() {
  const input = useMemo(() => new InputManager(), []);
  const engine = useMemo(() => new EngineSound(), []);
  const bikeRef = useRef<BikeModelHandle>(null);
  const playerRef = useRef<PlayerModelHandle>(null);
  const cameraRef = useRef<Camera | null>(null);
  const [world, setWorld] = useState<WorldData | null>(null);
  const [markers, setMarkers] = useState<Marker[]>([]);
  /** GameLoop placed the spawns and owns the mode from here on. */
  const [loopReady, setLoopReady] = useState(false);
  const [modelsReady, setModelsReady] = useState(false);
  const [editorParam, setEditorParam] = useState(false);
  const preEditorMode = useRef<GameMode>("walk");
  const hud = useHud();
  const ready = loopReady && modelsReady;
  const editing = hud.mode === "editor";

  // Rapid taps on iOS select text, show the magnifier / callout, or double-tap zoom (Safari
  // ignores user-scalable=no). Block those page-wide while the game is mounted; form fields
  // (editor, pause menu) keep normal behaviour.
  useEffect(() => {
    const isField = (t: EventTarget | null) =>
      t instanceof HTMLElement && !!t.closest("input, textarea, select, [contenteditable='true']");
    const block = (e: Event) => {
      if (!isField(e.target)) e.preventDefault();
    };
    const body = document.body.style;
    const props = ["user-select", "-webkit-user-select", "-webkit-touch-callout"];
    const prev = props.map((k) => body.getPropertyValue(k));
    props.forEach((k) => body.setProperty(k, "none"));
    const opts = { passive: false };
    document.addEventListener("selectstart", block);
    document.addEventListener("dblclick", block, opts);
    document.addEventListener("contextmenu", block);
    document.addEventListener("gesturestart", block, opts); // iOS pinch zoom
    return () => {
      props.forEach((k, i) => body.setProperty(k, prev[i]));
      document.removeEventListener("selectstart", block);
      document.removeEventListener("dblclick", block);
      document.removeEventListener("contextmenu", block);
      document.removeEventListener("gesturestart", block);
      window.getSelection()?.removeAllRanges();
    };
  }, []);

  // settings + input lifecycle
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    // showTouch is a device property: never trust a value persisted on another device.
    const touch = navigator.maxTouchPoints > 0 || params.get("touch") === "1";
    updateSettings({ ...loadSettings(), showTouch: params.get("touch") === "0" ? false : touch });
    setEditorParam(IS_DEV && params.get("editor") === "1");
    loadTimeFlow();
    if (IS_DEV) {
      // dev-only debug handles (stepping/driving from the console, audio spies in tests)
      const w = window as unknown as { __pg?: typeof game; __pgDev?: object };
      w.__pg = game;
      w.__pgDev = { engine, getRoadPath, RAMPS, TUNNEL, BRIDGE, getLapInfo, getWrongWay };
    }
    input.attach(window);
    const start = () => engine.start();
    window.addEventListener("pointerdown", start);
    window.addEventListener("keydown", start);
    const vis = () => {
      if (document.hidden && (game.mode === "walk" || game.mode === "ride")) setMode("paused");
    };
    document.addEventListener("visibilitychange", vis);
    return () => {
      window.removeEventListener("pointerdown", start);
      window.removeEventListener("keydown", start);
      document.removeEventListener("visibilitychange", vis);
      input.detach();
      engine.dispose();
    };
  }, [input, engine]);

  // world loading
  useEffect(() => {
    let cancelled = false;
    game.mode = "loading";
    game.loadingProgress = 0.05;
    game.loadingLabel = "LOADING WORLD...";
    notifyHud(true);
    (async () => {
      let w: WorldData;
      let m: Marker[];
      const file = await loadWorldFile(WORLD_FILE_URL);
      if (cancelled) return;
      game.loadingProgress = 0.3;
      notifyHud(true);
      if (file) {
        const d = deserializeWorld(file);
        w = d.world;
        m = d.markers;
      } else {
        await new Promise((r) => setTimeout(r, 30));
        const g = generateWorld(DEFAULT_SEED, experiences);
        w = g.world;
        m = g.markers;
      }
      if (cancelled) return;
      game.markers = m;
      game.loadingProgress = 0.6;
      game.loadingLabel = "LOADING MODELS...";
      notifyHud(true);
      setMarkers(m);
      setWorld(w);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (IS_DEV && world) (window as unknown as { __pgWorld?: WorldData }).__pgWorld = world;
  }, [world]);

  // model readiness polling (both handles); GameLoop owns spawn + mode
  useEffect(() => {
    if (!world) return;
    const id = setInterval(() => {
      const b = bikeRef.current?.ready ?? false;
      const p = playerRef.current?.ready ?? false;
      game.loadingProgress = 0.6 + (Number(b) + Number(p)) * 0.2;
      notifyHud(true);
      if (b && p) {
        clearInterval(id);
        setModelsReady(true);
      }
    }, 100);
    return () => clearInterval(id);
  }, [world]);

  // ?editor=1: open the editor once everything is loaded
  useEffect(() => {
    if (!ready || !editorParam || game.mode === "editor") return;
    // Let GameLoop render a few frames first: the editor's fly camera starts from wherever the
    // game camera rig left the camera, and right after spawn the rig has not placed it yet.
    let frames = 0;
    let id = requestAnimationFrame(function tick() {
      if (++frames < 3) {
        id = requestAnimationFrame(tick);
        return;
      }
      preEditorMode.current = game.mode === "ride" ? "ride" : "walk";
      setMode("editor");
    });
    return () => cancelAnimationFrame(id);
  }, [ready, editorParam]);

  // F8 toggles the editor (local dev builds only)
  useEffect(() => {
    if (!ready || !IS_DEV) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "F8") return;
      e.preventDefault();
      if (game.mode === "editor") {
        setMode(preEditorMode.current);
      } else if (game.mode === "walk" || game.mode === "ride" || game.mode === "paused") {
        const m = game.mode === "paused" ? game.resumeMode : game.mode;
        preEditorMode.current = m === "ride" ? "ride" : "walk";
        setMode("editor");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ready, editorParam]);

  // The editor mutates game.markers in place; YearSigns / CareerZones memoise on the array, so
  // hand them a fresh copy whenever the editor closes (no reload needed after a marker edit).
  const wasEditing = useRef(false);
  useEffect(() => {
    if (wasEditing.current && !editing) setMarkers(game.markers.slice());
    wasEditing.current = editing;
  }, [editing]);

  useEffect(() => {
    engine.setMuted(hud.settings.muted);
  }, [engine, hud.settings.muted]);

  const onLoopReady = useCallback(() => setLoopReady(true), []);
  const onEditorExit = useCallback(() => {
    // "Play here": the editor already put the player under its camera
    preEditorMode.current = "walk";
    setMode("walk");
  }, []);
  const getTime = useCallback(() => game.timeOfDay, []);
  const follow = useCallback((): Vector3 => {
    if (game.mode === "editor" && cameraRef.current) return cameraRef.current.position;
    return game.mode === "ride" ? game.bike.pos : game.player.pos;
  }, []);
  const riding = hud.mode === "ride" || (hud.mode === "paused" && game.resumeMode === "ride");

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        background: "#0D0D12",
        overflow: "hidden",
        touchAction: "none",
        userSelect: "none",
        WebkitUserSelect: "none",
        WebkitTouchCallout: "none",
        WebkitTapHighlightColor: "transparent",
      }}
    >
      {world && (
        <Canvas
          shadows
          flat
          dpr={[1, 1.5]}
          gl={{ antialias: false, powerPreference: "high-performance" }}
          camera={{ fov: 60, near: 0.1, far: 400, position: [0, 20, -10] }}
          style={{ position: "absolute", inset: 0 }}
        >
          <CameraTap target={cameraRef} />
          <ChunkMeshes world={world} quality={hud.settings.quality} />
          <DayNight getTime={getTime} follow={follow} quality={hud.settings.quality} />
          <Suspense fallback={null}>
            <BikeModel ref={bikeRef} offsetY={BIKE_MODEL_OFFSET_Y} />
            <PlayerModel ref={playerRef} offsetY={PLAYER_MODEL_OFFSET_Y} />
          </Suspense>
          <YearSigns markers={markers} />
          <CareerZones markers={markers} />
          <GameLoop world={world} bike={bikeRef} player={playerRef} input={input} engine={engine} onReady={onLoopReady} />
          {/* after GameLoop: they read the bike/model/clock it has just updated this frame */}
          <TimeController />
          <BikeEffects bike={bikeRef} world={world} />
          <SpeedLines />
          <Clouds getTime={getTime} follow={follow} />
          <Fireflies world={world} follow={follow} />
          <LampLights world={world} follow={follow} quality={hud.settings.quality} />
          {hud.settings.quality === "high" && <PostFX />}
          <AutoQuality />
          {editing && EditorScene && (
            <Suspense fallback={null}>
              <EditorScene world={world} input={input} />
            </Suspense>
          )}
        </Canvas>
      )}

      {ready && !editing && (
        <>
          <Hud />
          <CareerCard />
          <TouchControls
            enabled={hud.settings.showTouch && hud.mode !== "paused"}
            prompt={hud.interactPrompt}
            actionLabel={riding ? "DRIFT" : "JUMP"}
            showBoost={riding}
            onChange={(s) => input.setTouch(s)}
          />
          {hud.mode === "paused" && <PauseMenu />}
        </>
      )}

      {ready && editing && world && Editor && (
        <Suspense fallback={null}>
          <Editor world={world} input={input} onExit={onEditorExit} />
        </Suspense>
      )}

      {!ready && <LoadingScreen engine={engine} />}
    </div>
  );
}
