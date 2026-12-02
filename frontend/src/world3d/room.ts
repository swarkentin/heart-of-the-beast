// A procedural 3D room per dungeon theme and backdrop kind (ADR 0044). Rooms are built from a small kit of chunky
// blocks - tiled floor, brick walls, pillars, a doorway, torches - coloured from the theme's palette and lit by
// its torches, so every theme gets a room without hand-made models. Plain arithmetic: unit-testable.
import { FloatList, type Rgb } from "./extrude.ts";
import { hexRgb } from "./colors.ts";
import type { BackdropKind } from "../scenes/backdrop.ts";
import type { Vec3 } from "./math.ts";

export type RoomTheme = { bg?: string; palette: string[]; light: number[]; shadow: number[]; fxc?: string[] };

export type RoomMesh = {
  /** Interleaved like rig meshes: position, normal, rgb, emissive. */
  floor: Float32Array;
  walls: Float32Array;
  props: Float32Array;
  torches: { p: Vec3; color: Rgb }[];
  /** Soft glows (braziers, altar orbs, gold) as x, y, z, r, g, b, size. */
  glows: number[];
  fog: Rgb;
  ambientSky: Rgb;
  ambientGround: Rgb;
  key: Rgb;
};

export const ROOM = { halfWidth: 7.5, back: -13, front: 7, wallHeight: 6.5 };

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const rgb255 = (c: number[]): Rgb => [c[0] / 255, c[1] / 255, c[2] / 255];

function box(out: FloatList, c: Vec3, s: Vec3, rgb: Rgb, emissive = 0) {
  const [x, y, z] = c, [hx, hy, hz] = [s[0] / 2, s[1] / 2, s[2] / 2];
  const faces: [Vec3, Vec3[]][] = [
    [[0, 0, 1], [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]]],
    [[0, 0, -1], [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]]],
    [[1, 0, 0], [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]]],
    [[-1, 0, 0], [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]]],
    [[0, 1, 0], [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]]],
    [[0, -1, 0], [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]]],
  ];
  for (const [n, q] of faces) for (const i of [0, 1, 2, 0, 2, 3]) out.push(x + q[i][0], y + q[i][1], z + q[i][2], n[0], n[1], n[2], rgb[0], rgb[1], rgb[2], emissive);
}

function quad(out: FloatList, corners: Vec3[], n: Vec3, rgb: Rgb) {
  for (const i of [0, 1, 2, 0, 2, 3]) out.push(corners[i][0], corners[i][1], corners[i][2], n[0], n[1], n[2], rgb[0], rgb[1], rgb[2], 0);
}

/** Deterministic 0..1 noise for prop placement, so a room looks the same every time it is shown. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const hashString = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

export function buildRoom(theme: RoomTheme, kind: BackdropKind, seedKey: string): RoomMesh {
  const floor = new FloatList(256), walls = new FloatList(4096), props = new FloatList(8192);
  const pal = theme.palette.map(hexRgb), shadow = rgb255(theme.shadow), light = rgb255(theme.light);
  const fog: Rgb = theme.bg ? hexRgb(theme.bg) : mix(shadow, [0, 0, 0], 0.4);
  const stone = mix(mix(pal[0] ?? [0.4, 0.4, 0.45], [0.45, 0.43, 0.47], 0.55), light, 0.08);
  const floorRgb = mix(mix(pal[1] ?? stone, [0.36, 0.34, 0.38], 0.6), shadow, 0.15);
  const trim = pal[2] ?? [0.8, 0.7, 0.5], accent = pal[3] ?? pal[0] ?? [0.6, 0.4, 0.5];
  const flame = theme.fxc?.[0] ? mix(hexRgb(theme.fxc[0]), [1, 0.72, 0.35], 0.35) : [1, 0.7, 0.35] as Rgb;
  const { halfWidth: W, back: B, front: F, wallHeight: H } = ROOM;
  const r = rng(hashString(seedKey + kind));
  const torches: RoomMesh["torches"] = [], glows: number[] = [];

  quad(floor, [[-W, 0, F], [W, 0, F], [W, 0, B], [-W, 0, B]], [0, 1, 0], floorRgb);
  // Side and back walls. The back wall leaves a dark doorway in the middle.
  quad(walls, [[-W, 0, B], [-W, 0, F], [-W, H, F], [-W, H, B]], [1, 0, 0], stone);
  quad(walls, [[W, 0, F], [W, 0, B], [W, H, B], [W, H, F]], [-1, 0, 0], stone);
  const door = kind === "boss" ? 2.4 : 1.6, doorH = kind === "boss" ? 4.6 : 3.8;
  quad(walls, [[-W, 0, B], [-door, 0, B], [-door, H, B], [-W, H, B]], [0, 0, 1], stone);
  quad(walls, [[door, 0, B], [W, 0, B], [W, H, B], [door, H, B]], [0, 0, 1], stone);
  quad(walls, [[-door, doorH, B], [door, doorH, B], [door, H, B], [-door, H, B]], [0, 0, 1], stone);
  box(props, [0, doorH / 2, B - 0.6], [door * 2, doorH, 0.2], mix(fog, [0, 0, 0], 0.7));
  // The doorway's frame: chunky jambs and a lintel with a keystone.
  const frame = mix(stone, trim, 0.25);
  box(props, [-door - 0.3, doorH / 2, B + 0.25], [0.6, doorH, 0.5], frame);
  box(props, [door + 0.3, doorH / 2, B + 0.25], [0.6, doorH, 0.5], frame);
  box(props, [0, doorH + 0.3, B + 0.25], [door * 2 + 1.2, 0.6, 0.5], frame);
  box(props, [0, doorH + 0.45, B + 0.4], [0.7, 0.8, 0.5], mix(frame, trim, 0.4));
  // A skirting step along the walls catches the light.
  box(props, [-W + 0.2, 0.15, (F + B) / 2], [0.4, 0.3, F - B], mix(stone, [0, 0, 0], 0.25));
  box(props, [W - 0.2, 0.15, (F + B) / 2], [0.4, 0.3, F - B], mix(stone, [0, 0, 0], 0.25));
  // Pillars with torches.
  const pillarZ = kind === "boss" ? [-1, -4.5, -8, -11.5] : [-2, -6.5, -11];
  for (const z of pillarZ) for (const side of [-1, 1]) {
    const x = side * (W - 0.9);
    box(props, [x, H / 2, z], [1.1, H, 1.1], mix(stone, light, 0.05));
    box(props, [x, 0.25, z], [1.5, 0.5, 1.5], mix(stone, [0, 0, 0], 0.15));
    box(props, [x, H - 0.3, z], [1.4, 0.4, 1.4], mix(stone, trim, 0.2));
    if (z > -12) {
      box(props, [x - side * 0.65, 2.3, z], [0.25, 0.25, 0.25], [0.3, 0.22, 0.16]);
      box(props, [x - side * 0.7, 2.55, z], [0.18, 0.4, 0.18], [0.36, 0.26, 0.18]);
      torches.push({ p: [x - side * 0.72, 2.95, z], color: flame });
    }
  }
  // Floor details: rubble and bones in the corners, so the floor is not a bare plane.
  for (let i = 0; i < 18; i++) {
    const side = r() > 0.5 ? 1 : -1, x = side * (W - 1.6 - r() * 2.2), z = B + 1 + r() * (F - B - 4), s = 0.15 + r() * 0.3;
    box(props, [x, s / 2, z], [s * (1 + r()), s, s * (1 + r())], mix(stone, r() > 0.6 ? trim : [0.2, 0.2, 0.22], 0.3 + r() * 0.3));
  }
  const brazier = (x: number, z: number, big = 1) => {
    box(props, [x, 0.45 * big, z], [0.7 * big, 0.9 * big, 0.7 * big], mix(stone, [0.1, 0.1, 0.1], 0.4));
    box(props, [x, 0.95 * big, z], [1.0 * big, 0.2 * big, 1.0 * big], mix(trim, [0.2, 0.15, 0.1], 0.4));
    torches.push({ p: [x, 1.25 * big, z], color: flame });
  };
  if (kind === "entry") { brazier(-3.2, B + 2.2); brazier(3.2, B + 2.2); }
  if (kind === "event") {
    box(props, [0, 0.6, B + 2.2], [2.6, 1.2, 1.4], mix(stone, trim, 0.3));
    box(props, [0, 1.3, B + 2.2], [2.9, 0.2, 1.7], mix(trim, stone, 0.3));
    glows.push(0, 1.9, B + 2.2, ...accent, 0.9);
    torches.push({ p: [0, 1.9, B + 2.2], color: mix(accent, [1, 1, 1], 0.3) });
  }
  if (kind === "boss") {
    for (let i = 0; i < 3; i++) box(props, [0, 0.15 + i * 0.3, B + 3.2 - i * 0.9], [W * 1.4 - i * 1.5, 0.3 + i * 0.6, 1.0 + i * 0.9], mix(stone, trim, 0.1 + i * 0.08));
    for (const side of [-1, 1]) {
      box(props, [side * 4.2, 3.2, B + 0.15], [1.4, 4, 0.1], mix(pal[0] ?? accent, [0.5, 0.05, 0.05], 0.35));
      box(props, [side * 4.2, 1.15, B + 0.15], [1.4, 0.2, 0.12], trim);
      brazier(side * 3.4, B + 4.6, 1.3);
    }
  }
  if (kind === "vault") {
    for (const [x, z] of [[-3, B + 2.5], [3, B + 2.5], [-4.6, B + 5], [4.6, B + 5]]) {
      box(props, [x, 0.4, z], [1.3, 0.8, 0.9], [0.45, 0.28, 0.16]);
      box(props, [x, 0.84, z], [1.35, 0.12, 0.95], trim);
      glows.push(x, 0.9, z, 1, 0.8, 0.3, 0.7);
    }
    torches.push({ p: [0, 1.2, B + 3], color: [1, 0.82, 0.4] });
  }
  if (kind === "corridor") {
    for (let i = 0; i < 4; i++) { const x = (r() - 0.5) * 6, z = B + 2 + r() * 4; box(props, [x, 0.12, z], [0.5 + r() * 0.6, 0.24, 0.4 + r() * 0.5], mix(stone, [0.15, 0.15, 0.15], 0.3)); }
  }
  return {
    floor: floor.view().slice(), walls: walls.view().slice(), props: props.view().slice(), torches, glows, fog,
    ambientSky: mix(light, fog, 0.55).map((v) => v * 0.55) as Rgb,
    ambientGround: mix(shadow, fog, 0.5).map((v) => v * 0.5) as Rgb,
    key: mix(light, [1, 1, 1], 0.2).map((v) => v * 0.55) as Rgb,
  };
}
