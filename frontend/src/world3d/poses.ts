// Continuous poses for the rigs. The sprite sheets bake each animation into a handful of frames; the 3D view
// samples the same pose library (scripts/pixel-art/anim.mjs) at any moment in time, so a move flows instead of
// stepping, and switching moves blends instead of cutting (ADR 0044).
import { keyPose, MOVES, POSE0 } from "../../../scripts/pixel-art/anim.mjs";
import type { Pose } from "../../../scripts/pixel-art/rig-types.mjs";

export type AnimName = "idle" | "hit" | "attack" | "special" | "death";

/** The clip the 2D sprite machine is playing, as continuous time rather than frames. */
export type ClipState = {
  anim: AnimName;
  /** Frame window and rate, as in the sprite manifest. */
  from: number;
  to: number;
  fps: number;
  loop: boolean;
  /** Total frames of the animation (manifest). */
  frames: number;
  /** performance.now() when the clip started. */
  start: number;
};

/** The pose of animation `anim` (move `kind` for attack/special) at continuous frame position `f` of `n` frames. */
export function poseAt(anim: AnimName, kind: string | null, f: number, n: number): Pose {
  if (anim === "idle") {
    const ph = (f / Math.max(1, n)) * Math.PI * 2, s = Math.sin(ph), c = Math.cos(ph);
    return { ...POSE0, bob: s * 1.1, aLy: -s * 0.8, aRy: -s * 0.8, aLx: -c * 0.6, aRx: c * 0.6, glow: 0.65 + 0.3 * s, wave: ph, jaw: Math.max(0, s) * 0.15, wL: s * 3, wR: -s * 3, squash: s * 0.05, spread: 0.1 * s };
  }
  const keys = MOVES[anim === "hit" ? "hit" : anim === "death" ? "death" : kind ?? "slash"] ?? MOVES.slash;
  const t = n > 1 ? Math.max(0, Math.min(1, f / (n - 1))) : 0;
  return { ...keyPose(keys, t), wave: t * Math.PI * 2 };
}

/** Where a clip is at time `now`, as a continuous frame position (looping clips wrap, one-shots hold their last frame). */
export function clipFrame(clip: ClipState, now: number, reduced: boolean): number {
  if (reduced) return clip.to;
  const f = clip.from + ((now - clip.start) / 1000) * clip.fps;
  if (clip.loop) {
    const span = clip.to - clip.from + 1;
    return clip.from + (((f - clip.from) % span) + span) % span;
  }
  return Math.min(clip.to, f);
}

/** 0..1 through a one-shot clip (1 when finished); looping clips report 0. */
export function clipProgress(clip: ClipState, now: number): number {
  if (clip.loop) return 0;
  const span = Math.max(1, clip.to - clip.from);
  return Math.max(0, Math.min(1, ((now - clip.start) / 1000) * clip.fps / span));
}

/** Linear blend of two poses; keys missing on one side count as the rest pose. */
export function blendPose(a: Pose, b: Pose, t: number): Pose {
  if (t >= 1) return b;
  if (t <= 0) return a;
  const out: Pose = { ...b };
  for (const key of Object.keys(POSE0)) out[key] = (a[key] ?? POSE0[key]) + ((b[key] ?? POSE0[key]) - (a[key] ?? POSE0[key])) * t;
  // wave is a phase: blending it would spin wheels and flames backwards, so it follows the new clip.
  return out;
}

export { POSE0 };
