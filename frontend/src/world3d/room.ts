// A procedural 3D room per dungeon theme and backdrop kind (ADR 0044, 0045). Rooms are built from a small kit of
// chunky blocks - flagstone floor, brick walls, block pillars, timber beams, iron sconces, one doorway per exit and an
// entrance behind the party - coloured from the theme's palette. Every vertex carries a material id, and the
// shader textures each material procedurally (bump-mapped flagstones and bricks, wood grain, iron), so no image
// assets are needed. Plain arithmetic: unit-testable.
import { FloatList, MESH_FLOATS, type Rgb } from "./extrude.ts";
import { hexRgb } from "./colors.ts";
import type { BackdropKind } from "../scenes/backdrop.ts";
import type { Vec3 } from "./math.ts";
import { BACK_WALL, doorLayout, FRONT_WALL, type Door, type Exit3D } from "./doors.ts";

export type RoomTheme = { bg?: string; palette: string[]; light: number[]; shadow: number[]; fxc?: string[] };

/** Material ids, read by the shader. */
export const MAT = { plain: 0, floor: 1, brick: 2, block: 3, wood: 4, metal: 5, cloth: 6, dark: 7 } as const;

export type Torch = { p: Vec3; color: Rgb; seed: number };

export type RoomMesh = {
  /** Interleaved like rig meshes: position, normal, rgb, emissive, material. */
  mesh: Float32Array;
  /** The parts that cast shadows (pillars, props, beams), for the shadow pass. */
  casters: Float32Array;
  torches: Torch[];
  doors: Door[];
  /** Soft glows (braziers, altar orbs, gold) as x, y, z, r, g, b, size. */
  glows: number[];
  fog: Rgb;
  ambientSky: Rgb;
  ambientGround: Rgb;
  /** The party's lantern colour (the shadow-casting light). */
  lantern: Rgb;
  accent: Rgb;
};

export const ROOM = { halfWidth: 7.5, back: BACK_WALL, front: FRONT_WALL, wallHeight: 6.5, ceiling: 7.2 };

const mix = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const rgb255 = (c: number[]): Rgb => [c[0] / 255, c[1] / 255, c[2] / 255];

function box(out: FloatList, c: Vec3, s: Vec3, rgb: Rgb, mat: number, emissive = 0) {
  const [x, y, z] = c, [hx, hy, hz] = [s[0] / 2, s[1] / 2, s[2] / 2];
  const faces: [Vec3, Vec3[]][] = [
    [[0, 0, 1], [[-hx, -hy, hz], [hx, -hy, hz], [hx, hy, hz], [-hx, hy, hz]]],
    [[0, 0, -1], [[hx, -hy, -hz], [-hx, -hy, -hz], [-hx, hy, -hz], [hx, hy, -hz]]],
    [[1, 0, 0], [[hx, -hy, hz], [hx, -hy, -hz], [hx, hy, -hz], [hx, hy, hz]]],
    [[-1, 0, 0], [[-hx, -hy, -hz], [-hx, -hy, hz], [-hx, hy, hz], [-hx, hy, -hz]]],
    [[0, 1, 0], [[-hx, hy, hz], [hx, hy, hz], [hx, hy, -hz], [-hx, hy, -hz]]],
    [[0, -1, 0], [[-hx, -hy, -hz], [hx, -hy, -hz], [hx, -hy, hz], [-hx, -hy, hz]]],
  ];
  for (const [n, q] of faces) for (const i of [0, 1, 2, 0, 2, 3]) out.push(x + q[i][0], y + q[i][1], z + q[i][2], n[0], n[1], n[2], rgb[0], rgb[1], rgb[2], emissive, mat);
}

function quad(out: FloatList, corners: Vec3[], n: Vec3, rgb: Rgb, mat: number) {
  for (const i of [0, 1, 2, 0, 2, 3]) out.push(corners[i][0], corners[i][1], corners[i][2], n[0], n[1], n[2], rgb[0], rgb[1], rgb[2], 0, mat);
}

/** Deterministic 0..1 noise for prop placement, so a room looks the same every time it is shown. */
function rng(seed: number) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const hashString = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return h >>> 0; };

/** A wall in the z = `z` plane from x0 to x1, with openings cut for doors (facing `nz`). */
function wallWithDoors(out: FloatList, z: number, nz: number, doors: { x: number; width: number; height: number }[], rgb: Rgb) {
  const { halfWidth: W, wallHeight: H } = ROOM;
  const spans = [...doors].sort((a, b) => a.x - b.x);
  let x = -W;
  const panel = (x0: number, x1: number, y0: number, y1: number) => {
    if (x1 - x0 < 1e-3 || y1 - y0 < 1e-3) return;
    const c: Vec3[] = nz > 0 ? [[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]] : [[x1, y0, z], [x0, y0, z], [x0, y1, z], [x1, y1, z]];
    quad(out, c, [0, 0, nz], rgb, MAT.brick);
  };
  for (const d of spans) {
    panel(x, d.x - d.width, 0, H);
    panel(d.x - d.width, d.x + d.width, d.height, H);
    x = d.x + d.width;
  }
  panel(x, W, 0, H);
}

/** A doorway's frame, and what lies beyond it: a dark passage, or a stair dropping away. */
function doorway(out: FloatList, casters: FloatList, door: { x: number; width: number; height: number; stairs?: boolean }, z: number, dir: number, stone: Rgb, trim: Rgb, fog: Rgb) {
  const frame = mix(stone, trim, 0.25), deep = mix(fog, [0, 0, 0], 0.55), { x, width: w, height: h } = door;
  for (const target of [out, casters]) {
    box(target, [x - w - 0.3, h / 2, z + 0.25 * dir], [0.6, h, 0.5], frame, MAT.block);
    box(target, [x + w + 0.3, h / 2, z + 0.25 * dir], [0.6, h, 0.5], frame, MAT.block);
    box(target, [x, h + 0.3, z + 0.25 * dir], [w * 2 + 1.2, 0.6, 0.5], frame, MAT.block);
  }
  box(out, [x, h + 0.45, z + 0.42 * dir], [0.7, 0.8, 0.4], mix(frame, trim, 0.4), MAT.block);
  // The passage beyond: side walls, a ceiling and a far wall in shadow.
  const len = 4.5, zc = z - (len / 2) * dir;
  quad(out, [[x - w, 0, z], [x - w, 0, z - len * dir], [x - w, h, z - len * dir], [x - w, h, z]], [dir > 0 ? 1 : -1, 0, 0], mix(stone, deep, 0.5), MAT.brick);
  quad(out, [[x + w, 0, z - len * dir], [x + w, 0, z], [x + w, h, z], [x + w, h, z - len * dir]], [dir > 0 ? -1 : 1, 0, 0], mix(stone, deep, 0.5), MAT.brick);
  box(out, [x, h + 0.05, zc], [w * 2, 0.1, len], deep, MAT.dark);
  box(out, [x, h / 2, z - len * dir], [w * 2, h, 0.1], deep, MAT.dark);
  if (door.stairs) {
    // Steps going down into the dark.
    for (let i = 0; i < 7; i++) box(out, [x, -0.18 - i * 0.36, z - (0.3 + i * 0.55) * dir], [w * 2, 0.36, 0.6], mix(stone, deep, 0.2 + i * 0.1), MAT.block);
    box(out, [x, -1.4, z - 3.6 * dir], [w * 2, 2.8, 2], deep, MAT.dark);
  } else {
    box(out, [x, -0.02, zc], [w * 2, 0.04, len], mix(mix(stone, deep, 0.4), [0.3, 0.3, 0.32], 0.3), MAT.floor);
  }
}

export function buildRoom(theme: RoomTheme, kind: BackdropKind, seedKey: string, exits: Exit3D[] = []): RoomMesh {
  const out = new FloatList(8192), casters = new FloatList(4096);
  const pal = theme.palette.map(hexRgb), shadow = rgb255(theme.shadow), light = rgb255(theme.light);
  const fog: Rgb = theme.bg ? hexRgb(theme.bg) : mix(shadow, [0, 0, 0], 0.4);
  const stone = mix(mix(pal[0] ?? [0.4, 0.4, 0.45], [0.5, 0.47, 0.5], 0.55), light, 0.08);
  const floorRgb = mix(mix(pal[1] ?? stone, [0.42, 0.4, 0.43], 0.6), shadow, 0.1);
  const trim = pal[2] ?? [0.8, 0.7, 0.5], accent = pal[3] ?? pal[0] ?? [0.6, 0.4, 0.5];
  const flame = theme.fxc?.[0] ? mix(hexRgb(theme.fxc[0]), [1, 0.62, 0.28], 0.55) : [1, 0.62, 0.3] as Rgb;
  const wood: Rgb = mix([0.36, 0.24, 0.15], stone, 0.15), iron: Rgb = [0.22, 0.21, 0.23];
  const { halfWidth: W, back: B, front: F, wallHeight: H, ceiling: C } = ROOM;
  const r = rng(hashString(seedKey + kind));
  const torches: Torch[] = [], glows: number[] = [];
  const both = (c: Vec3, s: Vec3, rgb: Rgb, mat: number, e = 0) => { box(out, c, s, rgb, mat, e); box(casters, c, s, rgb, mat, e); };

  quad(out, [[-W, 0, F], [W, 0, F], [W, 0, B], [-W, 0, B]], [0, 1, 0], floorRgb, MAT.floor);
  quad(out, [[-W, 0, B], [-W, 0, F], [-W, H, F], [-W, H, B]], [1, 0, 0], stone, MAT.brick);
  quad(out, [[W, 0, F], [W, 0, B], [W, H, B], [W, H, F]], [-1, 0, 0], stone, MAT.brick);
  // A dark vaulted ceiling, and the gap between wall top and ceiling in shadow.
  quad(out, [[-W, C, B], [W, C, B], [W, C, F], [-W, C, F]], [0, -1, 0], mix(stone, fog, 0.7), MAT.block);
  quad(out, [[-W, H, B], [-W, H, F], [-W, C, F], [-W, C, B]], [1, 0, 0], mix(stone, fog, 0.6), MAT.block);
  quad(out, [[W, H, F], [W, H, B], [W, C, B], [W, C, F]], [-1, 0, 0], mix(stone, fog, 0.6), MAT.block);
  quad(out, [[-W, H, B], [W, H, B], [W, C, B], [-W, C, B]], [0, 0, 1], mix(stone, fog, 0.6), MAT.block);

  // The back wall: one doorway per exit (a stair for the way down). The front wall: the entrance we came in by.
  const doors = doorLayout(exits, kind === "boss");
  wallWithDoors(out, B, 1, doors, stone);
  for (const d of doors) doorway(out, casters, d, B, 1, stone, trim, fog);
  const entrance = { x: 0, width: 1.6, height: 3.8 };
  wallWithDoors(out, F, -1, [entrance], stone);
  doorway(out, casters, entrance, F, -1, stone, trim, fog);

  // Skirting along the side walls catches the light.
  box(out, [-W + 0.2, 0.15, (F + B) / 2], [0.4, 0.3, F - B], mix(stone, [0, 0, 0], 0.25), MAT.block);
  box(out, [W - 0.2, 0.15, (F + B) / 2], [0.4, 0.3, F - B], mix(stone, [0, 0, 0], 0.25), MAT.block);

  // Pillars carrying timber beams, with iron sconces.
  const pillarZ = kind === "boss" ? [-1, -4.5, -8, -11.5] : [-2, -6.5, -11];
  for (const z of pillarZ) {
    box(out, [0, H - 0.25, z], [W * 2, 0.5, 0.6], wood, MAT.wood);
    for (const side of [-1, 1]) {
      const x = side * (W - 0.9);
      both([x, H / 2, z], [1.1, H, 1.1], mix(stone, light, 0.05), MAT.block);
      both([x, 0.25, z], [1.5, 0.5, 1.5], mix(stone, [0, 0, 0], 0.15), MAT.block);
      both([x, H - 0.6, z], [1.4, 0.4, 1.4], mix(stone, trim, 0.2), MAT.block);
      if (z > -12) {
        const sx = x - side * 0.62;
        box(out, [sx, 2.25, z], [0.18, 0.08, 0.18], iron, MAT.metal);
        box(out, [sx - side * 0.06, 2.1, z], [0.06, 0.4, 0.06], iron, MAT.metal);
        box(out, [sx, 2.38, z], [0.26, 0.06, 0.26], iron, MAT.metal);
        box(out, [sx, 2.55, z], [0.11, 0.42, 0.11], wood, MAT.wood);
        box(out, [sx, 2.8, z], [0.16, 0.1, 0.16], [0.12, 0.08, 0.06], MAT.plain);
        torches.push({ p: [sx, 2.98, z], color: flame, seed: torches.length * 1.73 });
      }
    }
  }
  // Floor details: rubble and bones by the walls, so the floor is not a bare plane.
  for (let i = 0; i < 22; i++) {
    const side = r() > 0.5 ? 1 : -1, x = side * (W - 1.6 - r() * 2.2), z = B + 1 + r() * (F - B - 4), s = 0.15 + r() * 0.3;
    both([x, s / 2, z], [s * (1 + r()), s, s * (1 + r())], mix(stone, r() > 0.6 ? trim : [0.2, 0.2, 0.22], 0.3 + r() * 0.3), MAT.block);
  }
  const brazier = (x: number, z: number, big = 1) => {
    both([x, 0.45 * big, z], [0.7 * big, 0.9 * big, 0.7 * big], mix(stone, [0.1, 0.1, 0.1], 0.4), MAT.block);
    both([x, 0.95 * big, z], [1.0 * big, 0.2 * big, 1.0 * big], mix(iron, trim, 0.3), MAT.metal);
    torches.push({ p: [x, 1.25 * big, z], color: flame, seed: torches.length * 1.73 });
  };
  if (kind === "entry") { brazier(-3.6, B + 2.2); brazier(3.6, B + 2.2); }
  if (kind === "event") {
    both([0, 0.6, B + 2.4], [2.6, 1.2, 1.4], mix(stone, trim, 0.3), MAT.block);
    both([0, 1.3, B + 2.4], [2.9, 0.2, 1.7], mix(trim, stone, 0.3), MAT.block);
    glows.push(0, 1.9, B + 2.4, ...accent, 0.9);
    torches.push({ p: [0, 1.9, B + 2.4], color: mix(accent, [1, 1, 1], 0.3), seed: 9 });
  }
  if (kind === "boss") {
    for (let i = 0; i < 3; i++) both([0, 0.15 + i * 0.3, B + 3.4 - i * 0.9], [W * 1.4 - i * 1.5, 0.3 + i * 0.6, 1.0 + i * 0.9], mix(stone, trim, 0.1 + i * 0.08), MAT.block);
    for (const side of [-1, 1]) {
      box(out, [side * 5.4, 3.6, B + 0.12], [1.4, 4, 0.08], mix(pal[0] ?? accent, [0.55, 0.05, 0.05], 0.35), MAT.cloth);
      box(out, [side * 5.4, 1.55, B + 0.14], [1.4, 0.2, 0.1], trim, MAT.metal);
      brazier(side * 3.6, B + 4.8, 1.3);
    }
  }
  if (kind === "vault") {
    for (const [x, z] of [[-3, B + 2.8], [3, B + 2.8], [-4.6, B + 5.2], [4.6, B + 5.2]]) {
      both([x, 0.4, z], [1.3, 0.8, 0.9], [0.45, 0.28, 0.16], MAT.wood);
      box(out, [x, 0.84, z], [1.35, 0.12, 0.95], trim, MAT.metal);
      glows.push(x, 0.9, z, 1, 0.8, 0.3, 0.7);
    }
    torches.push({ p: [0, 1.2, B + 3], color: [1, 0.82, 0.4], seed: 5 });
  }
  if (kind === "corridor") {
    for (let i = 0; i < 4; i++) { const x = (r() - 0.5) * 6, z = B + 3 + r() * 4; both([x, 0.12, z], [0.5 + r() * 0.6, 0.24, 0.4 + r() * 0.5], mix(stone, [0.15, 0.15, 0.15], 0.3), MAT.block); }
  }
  return {
    mesh: out.view().slice(), casters: casters.view().slice(), torches, doors, glows, fog, accent,
    ambientSky: mix(light, fog, 0.55).map((v) => v * 0.42) as Rgb,
    ambientGround: mix(shadow, fog, 0.5).map((v) => v * 0.35) as Rgb,
    lantern: mix(mix(light, [1, 0.84, 0.62], 0.6), flame, 0.15),
  };
}

export { MESH_FLOATS };
