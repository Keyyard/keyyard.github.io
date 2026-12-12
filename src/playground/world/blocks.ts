import type { BlockDef, Facing } from "../core";

export type BlockName =
  | "air" | "grass" | "dirt" | "dirt_dark" | "stone" | "stone_dark" | "stone_light"
  | "cobble" | "planks" | "log" | "leaves" | "gold" | "diamond" | "sand" | "road"
  | "road_line" | "road_edge" | "ramp" | "water" | "glass" | "snow" | "obsidian"
  | "lamp" | "wool_red" | "wool_white" | "torch_light"
  | "road_slope_n" | "road_slope_e" | "road_slope_s" | "road_slope_w"
  | "road_edge_slope_n" | "road_edge_slope_e" | "road_edge_slope_s" | "road_edge_slope_w"
  | "grass_slope_n" | "grass_slope_e" | "grass_slope_s" | "grass_slope_w"
  | "lamp_post" | "fence";

export const FACINGS: readonly Facing[] = ["n", "e", "s", "w"];

const solid = (
  id: number,
  name: BlockName,
  top: string,
  side: string = top,
  bottom: string = side,
  extra: Partial<BlockDef> = {},
): BlockDef => ({ id, name, colors: { top, side, bottom }, solid: true, opaque: true, ...extra });

/**
 * Wedge block: rises 1 block across the cell toward `facing`. Never opaque and never
 * solid (horizontal collision ignores it); ground queries return its fractional surface.
 */
const slope = (id: number, name: BlockName, facing: Facing, top: string, side: string, bottom: string): BlockDef => ({
  id, name, shape: "slope", facing, colors: { top, side, bottom }, solid: false, opaque: false,
});

/** Ids are stable: append only. 0 = air. */
export const BLOCKS: BlockDef[] = [
  { id: 0, name: "air", colors: { top: "#000000", side: "#000000", bottom: "#000000" }, solid: false, opaque: false },
  // side is a slightly different green-brown than the top so the "CSS block" look reads
  solid(1, "grass", "#5D8A3C", "#6B7E3A", "#7C5C3A"),
  solid(2, "dirt", "#7C5C3A"),
  solid(3, "dirt_dark", "#5C3D1E"),
  solid(4, "stone", "#8B8B8B"),
  solid(5, "stone_dark", "#5A5A5A"),
  solid(6, "stone_light", "#B2B2B2"),
  solid(7, "cobble", "#6E6E6E"),
  solid(8, "planks", "#AA8850"),
  solid(9, "log", "#9B7349", "#5C3D1E", "#9B7349"),
  solid(10, "leaves", "#78B04A"),
  solid(11, "gold", "#F5C542"),
  solid(12, "diamond", "#4ECDC4"),
  solid(13, "sand", "#D9C98A"),
  solid(14, "road", "#2E2E36"),
  solid(15, "road_line", "#F0EAD6"),
  solid(16, "road_edge", "#4A4A55"),
  solid(17, "ramp", "#2E2E36"),
  { ...solid(18, "water", "#3A6EA5"), solid: false, opaque: false, transparent: 0.7 },
  { ...solid(19, "glass", "#CFE8F0"), opaque: false, transparent: 0.4 },
  solid(20, "snow", "#F0EAD6"),
  solid(21, "obsidian", "#0D0D12"),
  solid(22, "lamp", "#F5C542", "#F5C542", "#F5C542", { emissive: 1 }),
  solid(23, "wool_red", "#B3312C"),
  solid(24, "wool_white", "#E9ECEC"),
  // placeholder: non-solid glowing cube, does not cull neighbors
  { ...solid(25, "torch_light", "#FFD27A", "#FFD27A", "#FFD27A", { emissive: 1 }), solid: false, opaque: false },
  slope(26, "road_slope_n", "n", "#2E2E36", "#2E2E36", "#2E2E36"),
  slope(27, "road_slope_e", "e", "#2E2E36", "#2E2E36", "#2E2E36"),
  slope(28, "road_slope_s", "s", "#2E2E36", "#2E2E36", "#2E2E36"),
  slope(29, "road_slope_w", "w", "#2E2E36", "#2E2E36", "#2E2E36"),
  slope(30, "road_edge_slope_n", "n", "#4A4A55", "#4A4A55", "#4A4A55"),
  slope(31, "road_edge_slope_e", "e", "#4A4A55", "#4A4A55", "#4A4A55"),
  slope(32, "road_edge_slope_s", "s", "#4A4A55", "#4A4A55", "#4A4A55"),
  slope(33, "road_edge_slope_w", "w", "#4A4A55", "#4A4A55", "#4A4A55"),
  slope(34, "grass_slope_n", "n", "#5D8A3C", "#6B7E3A", "#7C5C3A"),
  slope(35, "grass_slope_e", "e", "#5D8A3C", "#6B7E3A", "#7C5C3A"),
  slope(36, "grass_slope_s", "s", "#5D8A3C", "#6B7E3A", "#7C5C3A"),
  slope(37, "grass_slope_w", "w", "#5D8A3C", "#6B7E3A", "#7C5C3A"),
  // dark iron lamp post and a wooden fence / rail (plain solid cubes)
  solid(38, "lamp_post", "#3A3A42", "#2B2B31", "#3A3A42"),
  solid(39, "fence", "#8A6A3E", "#7A5A32", "#8A6A3E"),
];

export const BLOCK = Object.fromEntries(BLOCKS.map((b) => [b.name, b])) as Record<BlockName, BlockDef>;

export function blockById(id: number): BlockDef {
  return BLOCKS[id] ?? BLOCKS[0];
}

export function blockByName(name: string): BlockDef | undefined {
  return (BLOCK as Record<string, BlockDef | undefined>)[name];
}

/** Slope block id for a base material and facing. */
export function slopeId(kind: "road" | "road_edge" | "grass", facing: Facing): number {
  return BLOCK[`${kind}_slope_${facing}` as BlockName].id;
}

/** True for wedge (shape "slope") blocks. */
export function isSlopeId(id: number): boolean {
  return BLOCKS[id]?.shape === "slope";
}

/**
 * Per-id slope facing table: 0 = not a slope, 1 = n (-z), 2 = e (+x), 3 = s (+z), 4 = w (-x).
 * Hot paths (collision, mesher) index this instead of reading BlockDef.
 */
export const SLOPE_FACING = new Uint8Array(256);
for (const b of BLOCKS) {
  if (b.shape === "slope") SLOPE_FACING[b.id] = 1 + FACINGS.indexOf(b.facing ?? "n");
}
