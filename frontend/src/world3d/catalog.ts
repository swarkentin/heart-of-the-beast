// Looks up the rig behind a sprite id or a hero class, with the materials it is coloured in (ADR 0044). The rigs
// are the pixel-art pipeline's own modules, so every creature that has sprite art also has a 3D form.
import { themes } from "../../../scripts/pixel-art/themes/index.mjs";
import { applySkin, heroes, heroTheme } from "../../../scripts/pixel-art/heroes.mjs";
import type { MatSpec, Pose, RigCanvas, ThemeDef } from "../../../scripts/pixel-art/rig-types.mjs";
import type { Material, Rgb } from "./extrude.ts";
import type { AnimName } from "./poses.ts";

export type Rig = {
  key: string;
  /** Cell size in art pixels (64, or 128 for bosses) and the rig's own scale within it. */
  size: number;
  s: number;
  tier: "monster" | "boss" | "hero";
  death: string;
  themeId: string;
  draw: (c: RigCanvas, p: Pose, s: number) => unknown;
  /** Which move of the pose library an animation plays. */
  kindFor: (anim: AnimName) => string | null;
  /** The material table for a pose (pulsing materials follow the pose's glow). */
  materials: (glow: number) => Record<string, Material>;
};

import { hexRgb } from "./colors.ts";
export { hexRgb };
const rgb255 = (c: number[]): Rgb => [c[0] / 255, c[1] / 255, c[2] / 255];
const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];

function materialTable(specs: Record<string, MatSpec>, shadow: number[]): (glow: number) => Record<string, Material> {
  const base = Object.entries(specs).map(([name, spec]) => {
    const o = typeof spec === "string" ? { color: spec } : spec;
    return { name, rgb: hexRgb(o.color), emissive: Boolean(o.emissive), pulse: Boolean(o.pulse) };
  });
  const dark = rgb255(shadow);
  return (glow) => {
    const out: Record<string, Material> = {};
    const g = Math.max(0, Math.min(1, glow));
    for (const m of base) out[m.name] = { rgb: m.pulse ? mixRgb(mixRgb(m.rgb, dark, 0.55), m.rgb, g) : m.rgb, emissive: m.emissive };
    return out;
  };
}

const themeById = new Map<string, ThemeDef>(themes.map((t) => [t.id, t]));
const rigCache = new Map<string, Rig | null>();

export function themeDef(id: string | undefined): ThemeDef {
  return (id && themeById.get(id)) || themeById.get("catacombs")!;
}

/** The rig of a "<theme>/<creature>" sprite id, or null if there is none. */
export function creatureRig(spriteId: string | undefined): Rig | null {
  if (!spriteId) return null;
  if (rigCache.has(spriteId)) return rigCache.get(spriteId)!;
  const [themeId, creatureId] = spriteId.split("/");
  const theme = themeById.get(themeId);
  const cr = theme?.creatures.find((c) => c.id === creatureId);
  let rig: Rig | null = null;
  if (theme && cr) {
    const boss = cr.tier === "boss", size = boss ? 128 : 64;
    rig = {
      key: spriteId, size, s: size / 64, tier: boss ? "boss" : "monster", death: cr.death || "crumble", themeId,
      draw: cr.draw,
      kindFor: (anim) => (anim === "attack" ? cr.attack : anim === "special" ? cr.special : null),
      materials: materialTable({ ...theme.mats, ...cr.mats }, theme.shadow),
    };
  }
  rigCache.set(spriteId, rig);
  return rig;
}

/** A hero's rig at a mastery tier and colour variant (the classic tier 3 look when none is recorded). */
export function heroRig(classId: string | undefined, tier = 3, variant = "heraldic"): Rig | null {
  const key = `hero/${classId}/${tier}/${variant}`;
  if (rigCache.has(key)) return rigCache.get(key)!;
  const h = heroes.find((item) => item.id === classId);
  let rig: Rig | null = null;
  if (h) {
    let mats: Record<string, MatSpec>;
    try { mats = applySkin(h, tier, variant).mats; } catch { mats = applySkin(h, 3, "heraldic").mats; }
    rig = {
      key, size: 64, s: 1, tier: "hero", death: "topple", themeId: "heroes",
      draw: (c, p, s) => h.draw(c, p, s, tier),
      kindFor: (anim) => (anim === "attack" || anim === "special" ? h.move : null),
      materials: materialTable(mats, heroTheme.shadow),
    };
  }
  rigCache.set(key, rig);
  return rig;
}
