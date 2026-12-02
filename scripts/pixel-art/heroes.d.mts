import type { MatSpec, Pose, RigCanvas } from "./rig-types.mjs";
export type HeroDef = {
  id: string;
  name: string;
  move: string;
  mats: Record<string, MatSpec>;
  roles: Record<string, string[]>;
  draw: (c: RigCanvas, p: Pose, s: number, tier: number) => unknown;
};
export const heroes: HeroDef[];
export const heroTheme: { id: string; bg: string; shadow: number[]; light: number[]; fxc: string[]; mats: Record<string, MatSpec> };
export const TIERS: number[];
export function applySkin(h: HeroDef, tier: number, variantId: string): { mats: Record<string, MatSpec>; fxc: string[] };
