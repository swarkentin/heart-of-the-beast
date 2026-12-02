// Where the 3D camera stands for each composition, and how a point of the 2D scene (the run screen's 1100x620
// drawing) maps into the 3D room. The 2D overlay (nameplates, intents, damage numbers, click targets) is still
// laid out in scene units, so every actor is placed where its 2D sprite would stand (ADR 0044).
import { add, cross, dot, normalize, scale, sub, type Vec3 } from "./math.ts";

export const SCENE_W = 1100;
export const SCENE_H = 620;

export type Camera = { eye: Vec3; target: Vec3; fovY: number };
export type View = "player" | "cast";

/** First person: eye height, looking slightly down the room. Cast: raised and pulled back behind the party. */
export const REST_CAMERA: Record<View, Camera> = {
  player: { eye: [0, 1.6, 0], target: [0, 1.15, -5], fovY: (55 * Math.PI) / 180 },
  cast: { eye: [0, 5.4, 4.2], target: [0, 0.4, -5], fovY: (44 * Math.PI) / 180 },
};

export type Basis = { f: Vec3; r: Vec3; u: Vec3; t: number; aspect: number };

export function basis(cam: Camera): Basis {
  const f = normalize(sub(cam.target, cam.eye)), r = normalize(cross(f, [0, 1, 0])), u = cross(r, f);
  return { f, r, u, t: Math.tan(cam.fovY / 2), aspect: SCENE_W / SCENE_H };
}

/** The (unnormalised) ray direction through scene point (sx, sy); its component along the view axis is 1. */
export function rayDir(cam: Camera, sx: number, sy: number): Vec3 {
  const b = basis(cam), nx = (sx / SCENE_W) * 2 - 1, ny = 1 - (sy / SCENE_H) * 2;
  return add(b.f, add(scale(b.r, nx * b.t * b.aspect), scale(b.u, ny * b.t)));
}

/** Where the ray through (sx, sy) meets the floor (y = 0). Points above the horizon are pushed far away. */
export function floorPoint(cam: Camera, sx: number, sy: number): Vec3 {
  const d = rayDir(cam, sx, sy);
  const k = d[1] < -1e-4 ? -cam.eye[1] / d[1] : 60;
  return add(cam.eye, scale(d, k));
}

/** The point on the ray through (sx, sy) that lies `depth` units along the view axis. */
export function pointAtDepth(cam: Camera, sx: number, sy: number, depth: number): Vec3 {
  return add(cam.eye, scale(rayDir(cam, sx, sy), depth));
}

/** How far a world point is along the view axis. */
export function depthOf(cam: Camera, p: Vec3): number {
  return dot(sub(p, cam.eye), basis(cam).f);
}

/** World units per scene unit for something standing at world point p (its distance along the view axis). */
export function worldPerScene(cam: Camera, p: Vec3): number {
  return (2 * depthOf(cam, p) * Math.tan(cam.fovY / 2)) / SCENE_H;
}

/** Projects a world point back into scene units (for tests and for placing 2D overlays). */
export function project(cam: Camera, p: Vec3): { x: number; y: number } {
  const b = basis(cam), d = sub(p, cam.eye), z = dot(d, b.f) || 1e-6;
  const nx = dot(d, b.r) / z / (b.t * b.aspect), ny = dot(d, b.u) / z / b.t;
  return { x: ((nx + 1) / 2) * SCENE_W, y: ((1 - ny) / 2) * SCENE_H };
}

/** Blends two cameras (for transitions). */
export function mixCamera(a: Camera, b: Camera, t: number): Camera {
  const m = (x: Vec3, y: Vec3): Vec3 => [x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t];
  return { eye: m(a.eye, b.eye), target: m(a.target, b.target), fovY: a.fovY + (b.fovY - a.fovY) * t };
}
