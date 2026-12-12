import { Color } from "three";
import { BLOCKS, type WorldData } from "../world";

/** Dust colour (sRGB-ish rgb 0..1, stored as linear Color) per block id. */
const table: Color[] = [];
let built = false;

function build() {
  built = true;
  const gray = new Color("#9a9aa2");
  for (const b of BLOCKS) {
    const n = b.name;
    const c = new Color(b.colors.top);
    if (n.startsWith("grass")) c.set("#7f8f4a"); // grass kicked up with dirt: green-brown
    else if (n.startsWith("road") || n === "ramp") c.copy(gray); // asphalt dust, lighter than the dark road
    else if (n === "sand") c.set("#e6d6a0");
    else if (n.startsWith("dirt")) c.set("#9a7a52");
    else if (n.startsWith("stone") || n === "cobble") c.lerp(gray, 0.4);
    else c.lerp(new Color("#ffffff"), 0.25);
    table[b.id] = c;
  }
}

const FALLBACK = new Color("#9a9aa2");

/** Colour of the first non-air block under (x, y, z), searching `depth` cells down. */
export function groundDustColor(world: WorldData, x: number, y: number, z: number, out: Color, depth = 4): Color {
  if (!built) build();
  const ix = Math.floor(x), iz = Math.floor(z);
  let iy = Math.floor(y);
  for (let i = 0; i < depth; i++, iy--) {
    const id = world.get(ix, iy, iz);
    if (id !== 0 && id !== 18) return out.copy(table[id] ?? FALLBACK);
  }
  return out.copy(FALLBACK);
}
