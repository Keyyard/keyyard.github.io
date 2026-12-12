import { experiences, type Experience, type ExperienceTier } from "../../data/experiences";

export { parseStartDate, careerZ } from "../worldgen";

export const TIER_COLORS: Record<ExperienceTier, string> = {
  diamond: "#4ECDC4",
  gold: "#F5C542",
  grass: "#78B04A",
  wood: "#AA8850",
  stone: "#8B8B8B",
};

export function tierColor(tier: ExperienceTier | string | undefined): string {
  return (tier && TIER_COLORS[tier as ExperienceTier]) || TIER_COLORS.stone;
}

export function getExperience(index: number | null | undefined): Experience | null {
  if (index == null) return null;
  return experiences[index] ?? null;
}
