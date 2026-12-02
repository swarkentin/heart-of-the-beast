// Types for the parts of the pixel-art pipeline the browser also runs: the opt-in 3D renderer (ADR 0044) draws
// the same rigs, in the same poses, as 3D primitives. These describe only what that renderer reads.

/** Named pose parameters (bob, lean, aLx, glow, wave, ...); every rig reads the same names. */
export type Pose = Record<string, number>;

/** The drawing surface a rig draws on: the pixel canvas in the build, a 3D primitive recorder in the browser. */
export interface RigCanvas {
  readonly w: number;
  readonly h: number;
  readonly floor: number;
  readonly cx: number;
  part(): RigCanvas;
  px(x: number, y: number, mat: string | null): RigCanvas;
  rect(x: number, y: number, w: number, h: number, mat: string | null): RigCanvas;
  srect(cx: number, y: number, hw: number, h: number, mat: string | null): RigCanvas;
  ell(cx: number, cy: number, rx: number, ry: number, mat: string | null): RigCanvas;
  poly(pts: number[][], mat: string | null): RigCanvas;
  line(x0: number, y0: number, x1: number, y1: number, mat: string | null, t0?: number, t1?: number): RigCanvas;
  limb(x0: number, y0: number, x1: number, y1: number, l1: number, l2: number, mat: string | null, t0: number, t1?: number, bend?: number, t2?: number): number[];
}

export type MatSpec = string | { color: string; emissive?: boolean; pulse?: boolean; glow?: number; glowR?: number; flat?: boolean };

export type CreatureDef = {
  id: string;
  name: string;
  tier?: "monster" | "boss";
  attack: string;
  special: string;
  death?: string;
  attackName?: string;
  specialName?: string;
  mats?: Record<string, MatSpec>;
  fxc?: string[];
  draw: (c: RigCanvas, p: Pose, s: number) => unknown;
};

export type ThemeDef = {
  id: string;
  name: string;
  bg?: string;
  shadow: number[];
  light: number[];
  fxc?: string[];
  palette: string[];
  mats: Record<string, MatSpec>;
  creatures: CreatureDef[];
};
