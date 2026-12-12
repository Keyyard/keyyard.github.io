import { Color, Vector3 } from "three";

export interface SkyPalette {
  zenith: Color;
  horizon: Color;
  fog: Color;
  sunColor: Color;
  sunIntensity: number;
  ambient: number;
  moonIntensity: number;
  starAlpha: number;
}

interface Key {
  t: number;
  zenith: string;
  horizon: string;
  fog: string;
  sun: string;
  sunI: number;
  amb: number;
  moon: number;
  stars: number;
}

// 0 midnight, 0.25 sunrise, 0.5 noon, 0.75 sunset. Last key repeats t=0 at 1.
const NIGHT: Omit<Key, "t"> = {
  zenith: "#05050a",
  horizon: "#0d0d12",
  fog: "#0d0d12",
  sun: "#ff9a4a",
  sunI: 0,
  // night stays readable for driving: dark sky, but the road and props keep some moonlight
  amb: 0.3,
  moon: 0.5,
  stars: 1,
};

const KEYS: Key[] = [
  { t: 0, ...NIGHT },
  { ...NIGHT, t: 0.19, zenith: "#07070f", horizon: "#16141f", fog: "#16141f" },
  { t: 0.25, zenith: "#3d4a7a", horizon: "#f0905a", fog: "#d98a6e", sun: "#ffb070", sunI: 0.6, amb: 0.4, moon: 0.1, stars: 0.25 },
  { t: 0.31, zenith: "#5c8fd0", horizon: "#f2c9a0", fog: "#cfc6c0", sun: "#ffe0b0", sunI: 1.1, amb: 0.55, moon: 0, stars: 0 },
  { t: 0.42, zenith: "#4f94e0", horizon: "#9fc9ef", fog: "#a9cdee", sun: "#fff4dc", sunI: 1.6, amb: 0.7, moon: 0, stars: 0 },
  { t: 0.5, zenith: "#4a8fe0", horizon: "#9cc8f0", fog: "#a6cdf0", sun: "#ffffff", sunI: 1.8, amb: 0.75, moon: 0, stars: 0 },
  { t: 0.58, zenith: "#4f94e0", horizon: "#9fc9ef", fog: "#a9cdee", sun: "#fff4dc", sunI: 1.6, amb: 0.7, moon: 0, stars: 0 },
  { t: 0.69, zenith: "#5a86c8", horizon: "#f2c090", fog: "#d2bfb0", sun: "#ffd090", sunI: 1.1, amb: 0.55, moon: 0, stars: 0 },
  { t: 0.75, zenith: "#46467e", horizon: "#f27a5a", fog: "#cf7a6a", sun: "#ff9060", sunI: 0.6, amb: 0.4, moon: 0.1, stars: 0.25 },
  { t: 0.81, ...NIGHT, zenith: "#0b0b1c", horizon: "#2a1d33", fog: "#241c2c" },
  { t: 1, ...NIGHT },
];

interface ParsedKey {
  t: number;
  zenith: Color;
  horizon: Color;
  fog: Color;
  sun: Color;
  sunI: number;
  amb: number;
  moon: number;
  stars: number;
}

let parsed: ParsedKey[] | null = null;
const out: SkyPalette = {
  zenith: new Color(),
  horizon: new Color(),
  fog: new Color(),
  sunColor: new Color(),
  sunIntensity: 0,
  ambient: 0,
  moonIntensity: 0,
  starAlpha: 0,
};

function parse(): ParsedKey[] {
  if (!parsed) {
    parsed = KEYS.map((k) => ({
      t: k.t,
      zenith: new Color(k.zenith),
      horizon: new Color(k.horizon),
      fog: new Color(k.fog),
      sun: new Color(k.sun),
      sunI: k.sunI,
      amb: k.amb,
      moon: k.moon,
      stars: k.stars,
    }));
  }
  return parsed;
}

/**
 * Sky palette for time of day `t` (0..1). Returns a shared object that is
 * overwritten on every call; copy values you need to keep.
 */
export function getSkyPalette(t: number): SkyPalette {
  const keys = parse();
  t = t - Math.floor(t);
  let i = 0;
  while (i < keys.length - 2 && t >= keys[i + 1].t) i++;
  const a = keys[i];
  const b = keys[i + 1];
  const span = b.t - a.t;
  let f = span > 0 ? (t - a.t) / span : 0;
  f = f * f * (3 - 2 * f);
  out.zenith.copy(a.zenith).lerp(b.zenith, f);
  out.horizon.copy(a.horizon).lerp(b.horizon, f);
  out.fog.copy(a.fog).lerp(b.fog, f);
  out.sunColor.copy(a.sun).lerp(b.sun, f);
  out.sunIntensity = a.sunI + (b.sunI - a.sunI) * f;
  out.ambient = a.amb + (b.amb - a.amb) * f;
  out.moonIntensity = a.moon + (b.moon - a.moon) * f;
  out.starAlpha = a.stars + (b.stars - a.stars) * f;
  return out;
}

/** Unit vector pointing from the world toward the sun. Moon is the negation. */
export function getSunDirection(t: number, target: Vector3): Vector3 {
  const a = (t - 0.25) * Math.PI * 2;
  return target.set(Math.cos(a), Math.sin(a), 0.35).normalize();
}
