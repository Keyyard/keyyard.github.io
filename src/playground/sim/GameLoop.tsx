import { useEffect, useRef, useState, type RefObject } from "react";
import { useFrame, useThree } from "@react-three/fiber";
import {
  BIKE_HALF_EXTENTS,
  DAY_LENGTH_SEC,
  WORLD_BOUNDS,
  emptyInput,
  damp,
  game,
  initialBikeState,
  initialPlayerState,
  notifyHud,
  setMode,
  updateSettings,
  type BikeState,
  type GameMode,
  type InputState,
  type PlayerState,
} from "../core";
import type { BikeModelHandle, PlayerModelHandle, PlayerAnim } from "../entities";
import type { EngineSound, EngineSoundState } from "../audio";
import type { InputManager } from "../input";
import { groundHeight, type WorldData } from "../world";
import { BIKE_TUNING, bikeRestY, createBikeAux, resetBike, resetBikeEvents, stepBike } from "./bikePhysics";
import { createWalkAux, playerRestY, resetPlayer, stepWalk } from "./walkPhysics";
import { CameraRig } from "./cameraRig";
import { canMount, dismount, interactPromptFor, mount, syncRiderToBike } from "./mount";
import { RoadIndex, type RespawnPoint } from "./roadIndex";
import { simRequests } from "./control";
import { resetRace, resyncRace, updateRace } from "./race";

export interface GameLoopProps {
  world: WorldData;
  bike: RefObject<BikeModelHandle>;
  player: RefObject<PlayerModelHandle>;
  input: InputManager;
  engine: EngineSound;
  /** called once GameLoop has placed spawn positions (App shows "ready") */
  onReady?: () => void;
}

const STEP = 1 / 120;
const MAX_FRAME_DT = 1 / 20;
const MAX_STEPS = 8;
const STUCK_RESPAWN_SEC = 1.0;
/** Wall-hit sound: minimum intensity and re-trigger gap (s). */
const HIT_MIN = 0.08;
const HIT_COOLDOWN = 0.15;
/** Scrape loop level decay (1/s) between contacts. */
const SCRAPE_DECAY = 10;
/** Terrain surfaces are always >= minY + 2; a body whose bottom is below this sits on the void floor. */
const VOID_FLOOR_BOTTOM = WORLD_BOUNDS.minY + 1.2;

interface LoopState {
  rig: CameraRig;
  bikeAux: ReturnType<typeof createBikeAux>;
  walkAux: ReturnType<typeof createWalkAux>;
  road: RoadIndex | null;
  acc: number;
  /** Physics state before the last sub-step (render interpolates prev -> current). */
  prevBike: BikeState;
  prevPlayer: PlayerState;
  renderBike: BikeState;
  renderPlayer: PlayerState;
  neutral: InputState;
  audioStarted: boolean;
  lastMuted: boolean | null;
  wasActive: boolean;
  prevMode: GameMode;
  stuckTime: number;
  hitCooldown: number;
  scrape: number;
  respawnPt: RespawnPoint;
  engineState: EngineSoundState;
}

function createLoopState(): LoopState {
  return {
    rig: new CameraRig(),
    bikeAux: createBikeAux(),
    walkAux: createWalkAux(),
    road: null,
    acc: 0,
    prevBike: initialBikeState(),
    prevPlayer: initialPlayerState(),
    renderBike: initialBikeState(),
    renderPlayer: initialPlayerState(),
    neutral: emptyInput(),
    audioStarted: false,
    lastMuted: null,
    wasActive: false,
    prevMode: "loading",
    stuckTime: 0,
    hitCooldown: 0,
    scrape: 0,
    respawnPt: { x: 0, y: 0, z: 0, yaw: 0, s: 0 },
    engineState: { rpm: 0, throttle: 0, boosting: false, speed: 0, active: false },
  };
}

const hasAnyInput = (i: InputState) =>
  i.throttle !== 0 || i.steer !== 0 || i.handbrake || i.boost || i.interact || i.pause || i.mute || i.lookX !== 0 || i.lookY !== 0;

/** Ground surface under (x, z) searching down from `fromY`, falling back to the road table. */
function surfaceAt(world: WorldData, road: RoadIndex | null, x: number, z: number, fromY: number): number {
  const g = groundHeight(world, x, z, fromY, 64);
  if (g !== -Infinity) return g;
  const r = road ? road.surfaceNear(road.path.nearest(x, z).s) : NaN;
  return Number.isNaN(r) ? fromY : r;
}

function copyBike(dst: BikeState, src: BikeState) {
  dst.pos.copy(src.pos);
  dst.vel.copy(src.vel);
  dst.yaw = src.yaw;
  dst.roll = src.roll;
  dst.pitch = src.pitch;
  dst.speed = src.speed;
  dst.drifting = src.drifting;
  dst.boost = src.boost;
  dst.boosting = src.boosting;
  dst.grounded = src.grounded;
  dst.airTime = src.airTime;
  dst.steerVisual = src.steerVisual;
  dst.throttleVisual = src.throttleVisual;
}

function copyPlayer(dst: PlayerState, src: PlayerState) {
  dst.pos.copy(src.pos);
  dst.vel.copy(src.vel);
  dst.yaw = src.yaw;
  dst.headYaw = src.headYaw;
  dst.headPitch = src.headPitch;
  dst.grounded = src.grounded;
  dst.speed = src.speed;
  dst.mounted = src.mounted;
}

/** Forget interpolation history (teleports, mount / dismount, resume). */
function snapPrev(L: LoopState) {
  copyBike(L.prevBike, game.bike);
  copyPlayer(L.prevPlayer, game.player);
  L.acc = 0;
  L.bikeAux.stepLift = 0;
  L.walkAux.stepLift = 0;
}

/** Place player + bike at their spawn markers (or store defaults) and enter walk mode. */
function spawnAtStart(world: WorldData, L: LoopState, playerModel: PlayerModelHandle | null) {
  const bs = game.markers.find((m) => m.kind === "bike_spawn");
  const ps = game.markers.find((m) => m.kind === "player_spawn");
  const b0 = initialBikeState();
  const p0 = initialPlayerState();
  const bx = bs ? bs.pos[0] : b0.pos.x, by = bs ? bs.pos[1] : b0.pos.y, bz = bs ? bs.pos[2] : b0.pos.z;
  const px = ps ? ps.pos[0] : p0.pos.x, py = ps ? ps.pos[1] : p0.pos.y, pz = ps ? ps.pos[2] : p0.pos.z;
  const byaw = bs?.yaw ?? b0.yaw;
  const pyaw = ps?.yaw ?? p0.yaw;
  resetBike(game.bike, bx, bikeRestY(surfaceAt(world, L.road, bx, bz, by + 3)), bz, byaw, L.bikeAux);
  game.bike.boost = 1;
  game.bike.grounded = true;
  resetPlayer(game.player, px, playerRestY(surfaceAt(world, L.road, px, pz, py + 3)), pz, pyaw);
  game.player.mounted = false;
  playerModel?.attachTo(null);
  game.activeCareer = null;
  game.interactPrompt = null;
  game.camYaw = pyaw;
  game.camPitch = 0.35;
  L.rig.snap(pyaw, 0.35);
  L.stuckTime = 0;
  L.scrape = 0;
  resetRace();
  snapPrev(L);
  if (game.mode !== "editor") setMode("walk");
}

/**
 * Put the active vehicle back on the road near where it was lost: the nearest
 * loop point (backed up before the ramp when that point is in a ramp gap),
 * facing the driving direction, at rest.
 */
function respawn(world: WorldData, L: LoopState) {
  const road = L.road;
  const riding = game.mode === "ride";
  const src = riding ? game.bike.pos : game.player.pos;
  let x = src.x, z = src.z, yaw = riding ? game.bike.yaw : game.player.yaw;
  let g = NaN;
  if (road) {
    const pt = road.respawnPoint(src.x, src.z, L.respawnPt);
    x = pt.x;
    z = pt.z;
    yaw = pt.yaw;
    g = pt.y;
  }
  if (Number.isNaN(g)) g = surfaceAt(world, road, x, z, WORLD_BOUNDS.maxY);
  if (riding) {
    const boost = game.bike.boost;
    resetBike(game.bike, x, bikeRestY(g), z, yaw, L.bikeAux);
    game.bike.boost = boost;
    syncRiderToBike(game.player, game.bike);
    L.rig.snap(yaw, 0.2);
  } else {
    resetPlayer(game.player, x, playerRestY(g), z, yaw);
    L.rig.snap(yaw, 0.35);
  }
  L.stuckTime = 0;
  L.scrape = 0;
  resyncRace();
  snapPrev(L);
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpAngle = (a: number, b: number, t: number) => a + Math.atan2(Math.sin(b - a), Math.cos(b - a)) * t;

/** Render pose = interpolation between the last two physics states (alpha = acc / STEP). */
function copyRenderBike(dst: BikeState, prev: BikeState, cur: BikeState, alpha: number, lift: number) {
  dst.pos.lerpVectors(prev.pos, cur.pos, alpha);
  dst.pos.y -= lift;
  dst.vel.lerpVectors(prev.vel, cur.vel, alpha);
  dst.yaw = lerpAngle(prev.yaw, cur.yaw, alpha);
  dst.roll = lerp(prev.roll, cur.roll, alpha);
  dst.pitch = lerp(prev.pitch, cur.pitch, alpha);
  dst.speed = lerp(prev.speed, cur.speed, alpha);
  dst.drifting = cur.drifting;
  dst.boost = cur.boost;
  dst.boosting = cur.boosting;
  dst.grounded = cur.grounded;
  dst.airTime = cur.airTime;
  dst.steerVisual = lerp(prev.steerVisual, cur.steerVisual, alpha);
  dst.throttleVisual = lerp(prev.throttleVisual, cur.throttleVisual, alpha);
}

function copyRenderPlayer(dst: PlayerState, prev: PlayerState, cur: PlayerState, alpha: number, lift: number) {
  dst.pos.lerpVectors(prev.pos, cur.pos, alpha);
  dst.pos.y -= lift;
  dst.vel.lerpVectors(prev.vel, cur.vel, alpha);
  dst.yaw = lerpAngle(prev.yaw, cur.yaw, alpha);
  dst.headYaw = lerp(prev.headYaw, cur.headYaw, alpha);
  dst.headPitch = lerp(prev.headPitch, cur.headPitch, alpha);
  dst.grounded = cur.grounded;
  dst.speed = lerp(prev.speed, cur.speed, alpha);
  dst.mounted = cur.mounted;
}

/**
 * The single per-frame driver: input, fixed-step physics, mount/dismount,
 * models, camera, time of day, engine sound, career zones, HUD.
 */
export default function GameLoop({ world, bike, player, input, engine, onReady }: GameLoopProps): null {
  const camera = useThree((s) => s.camera);
  const [L] = useState(createLoopState);
  const onReadyRef = useRef(onReady);

  useEffect(() => {
    onReadyRef.current = onReady;
  }, [onReady]);

  useEffect(() => {
    L.road = new RoadIndex(world);
    spawnAtStart(world, L, player.current);
    engine.setMuted(game.settings.muted);
    L.lastMuted = game.settings.muted;
    onReadyRef.current?.();
  }, [world, engine, L, player]);

  // silence every loop when the loop unmounts (route change, editor swap)
  useEffect(
    () => () => {
      engine.setScrape(0);
      engine.setPaused(true);
    },
    [engine],
  );

  useFrame((state, delta) => {
    const dt = Math.min(Math.max(delta, 0), MAX_FRAME_DT);
    const bikeModel = bike.current;
    const playerModel = player.current;
    const inp = input.poll(dt);
    game.input = inp;

    if (!L.audioStarted && hasAnyInput(inp)) {
      engine.start();
      L.audioStarted = true;
    }
    if (inp.mute) updateSettings({ muted: !game.settings.muted });
    if (game.settings.muted !== L.lastMuted) {
      engine.setMuted(game.settings.muted);
      L.lastMuted = game.settings.muted;
    }
    if (inp.pause) {
      if (game.mode === "walk" || game.mode === "ride") setMode("paused");
      else if (game.mode === "paused") setMode(game.resumeMode === "ride" ? "ride" : "walk");
    }
    if (simRequests.restart) {
      simRequests.restart = false;
      spawnAtStart(world, L, playerModel);
    }

    const mode = game.mode;
    const active = mode === "walk" || mode === "ride";
    // paused / loading / editor (and hidden tabs, handled inside) are silent
    engine.setPaused(!active);
    if (active && !L.wasActive) {
      snapPrev(L);
      // coming back from the editor / loading: jump the camera; after a pause it just continues
      if (L.prevMode !== "paused") L.rig.snap();
    }
    L.wasActive = active;
    L.prevMode = mode;

    const b = game.bike;
    const p = game.player;
    const aux = L.bikeAux;
    resetBikeEvents(aux);

    if (active) {
      game.elapsed += dt;
      game.timeOfDay = (game.timeOfDay + dt / DAY_LENGTH_SEC) % 1;

      // ── mount / dismount ──
      const near = mode === "walk" && canMount(p, b);
      if (inp.interact) {
        engine.start();
        if (near) {
          mount(p, b, bikeModel, playerModel);
          engine.playMount();
          copyPlayer(L.prevPlayer, p);
        } else if (mode === "ride") {
          // always succeeds (falls back to the bike's own spot / on top of it)
          dismount(world, p, b, bikeModel, playerModel);
          engine.playDismount();
          engine.setScrape(0);
          L.scrape = 0;
          copyPlayer(L.prevPlayer, p);
        }
      }

      // ── fixed-step physics ──
      const riding = game.mode === "ride";
      aux.ridden = riding;
      L.acc = Math.min(L.acc + dt, STEP * MAX_STEPS);
      while (L.acc >= STEP) {
        L.acc -= STEP;
        copyBike(L.prevBike, b);
        copyPlayer(L.prevPlayer, p);
        const bl = aux.stepLift, wl = L.walkAux.stepLift;
        stepBike(world, b, riding ? inp : L.neutral, STEP, aux);
        if (riding) syncRiderToBike(p, b);
        else stepWalk(world, p, inp, game.camYaw, STEP, game.camPitch, L.walkAux);
        // a step-up is shown through the decaying stepLift offset: raise the
        // previous pose by the same amount so interpolation does not dip
        L.prevBike.pos.y += aux.stepLift - bl;
        L.prevPlayer.pos.y += L.walkAux.stepLift - wl;
      }

      // ── stuck / fell out of the world ──
      const veh = riding ? b.pos : p.pos;
      const halfY = riding ? BIKE_HALF_EXTENTS[1] : 0.9;
      if (veh.y < WORLD_BOUNDS.minY - 5 || veh.y - halfY < VOID_FLOOR_BOTTOM) {
        respawn(world, L);
      } else if (L.road && L.road.belowRoad(world, veh.x, veh.y - halfY, veh.z)) {
        L.stuckTime += dt;
        if (L.stuckTime > STUCK_RESPAWN_SEC) respawn(world, L);
      } else {
        L.stuckTime = 0;
      }

      // ── events → sound + shake ──
      const ev = aux.events;
      if (riding) {
        if (ev.boostStarted) {
          engine.playBoostStart();
          L.rig.addShake(0.35);
        }
        if (ev.landed > 0) {
          engine.playLand(ev.landed);
          L.rig.addShake(0.3 + ev.landed * 0.6);
        }
        L.hitCooldown = Math.max(0, L.hitCooldown - dt);
        if (ev.wallHit > HIT_MIN && L.hitCooldown <= 0) {
          engine.playHit(ev.wallHit);
          L.rig.addShake(0.25 + ev.wallHit * 0.65);
          L.hitCooldown = HIT_COOLDOWN;
        }
        // scrape loop: held up by contacts, fades quickly between them
        L.scrape = Math.max(ev.scrape, L.scrape * Math.exp(-SCRAPE_DECAY * dt));
        if (L.scrape < 0.02) L.scrape = 0;
      } else {
        L.scrape = 0;
      }
      engine.setScrape(L.scrape);

      // ── laps / wrong way ──
      if (L.road) updateRace(L.road, b.pos.x, b.pos.z, b.vel.x, b.vel.z, game.mode === "ride", dt);

      // ── prompt + career zone ──
      const nearNow = game.mode === "walk" && canMount(p, b);
      game.interactPrompt = interactPromptFor(game.mode, nearNow, game.settings.showTouch);
      const vp = game.mode === "ride" ? b.pos : p.pos;
      let best: number | null = null;
      let bestD = Infinity;
      for (const m of game.markers) {
        if (m.kind !== "career_zone" || m.careerIndex === undefined) continue;
        const dx = vp.x - m.pos[0], dz = vp.z - m.pos[2];
        const d2 = dx * dx + dz * dz;
        const r = m.radius ?? 9;
        if (d2 <= r * r && d2 < bestD) {
          bestD = d2;
          best = m.careerIndex;
        }
      }
      game.activeCareer = best;
    }

    // ── render state (interpolated between physics steps) ──
    const alpha = L.acc / STEP;
    aux.stepLift = damp(aux.stepLift, 0, 16, dt);
    L.walkAux.stepLift = damp(L.walkAux.stepLift, 0, 18, dt);
    copyRenderBike(L.renderBike, L.prevBike, b, alpha, aux.stepLift);
    copyRenderPlayer(L.renderPlayer, L.prevPlayer, p, alpha, L.walkAux.stepLift);

    if (mode !== "editor") {
      // safety net: keep the rider model's parenting in step with the logical state
      if (playerModel && p.mounted !== playerModel.attached) {
        if (!p.mounted) playerModel.attachTo(null);
        else if (bikeModel) playerModel.attachTo(bikeModel.seatAnchor, [0, 0, 0]);
      }
      if (active) {
        const rp = L.renderPlayer;
        if (p.mounted) {
          rp.headYaw = Math.max(-1, Math.min(1, Math.atan2(Math.sin(game.camYaw - b.yaw), Math.cos(game.camYaw - b.yaw))));
          rp.headPitch = -game.camPitch * 0.5;
        }
        const anim: PlayerAnim = p.mounted ? "ride" : p.speed > 0.3 ? "walk" : "idle";
        bikeModel?.update(dt, L.renderBike, game.elapsed);
        playerModel?.update(dt, rp, anim, game.elapsed);
      }

      // ── camera (gentle follow without input while paused/loading) ──
      const camMode = (active ? game.mode : game.resumeMode) === "ride" && p.mounted ? "ride" : "walk";
      const lx = active ? inp.lookX : 0;
      const ly = active ? inp.lookY : 0;
      L.rig.update(camera, camMode, L.renderBike, L.renderPlayer, lx, ly, dt, world, state.clock.elapsedTime);
      game.camYaw = L.rig.yaw;
      game.camPitch = L.rig.pitch;
    }

    // ── engine ──
    const es = L.engineState;
    const rpm = Math.abs(b.speed) / BIKE_TUNING.maxSpeed;
    es.rpm = Math.min(1, rpm * 0.7 + b.throttleVisual * 0.3 + (b.boosting ? 0.15 : 0));
    es.throttle = b.throttleVisual;
    es.boosting = b.boosting && game.mode === "ride";
    es.speed = Math.abs(b.speed);
    es.active = game.mode === "ride";
    engine.setState(es);

    notifyHud();
  });

  return null;
}
