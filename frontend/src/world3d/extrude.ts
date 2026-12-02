// A drawing surface for the pixel-art rigs that records 3D primitives instead of painting pixels (ADR 0044).
//
// Every creature and hero in scripts/pixel-art is drawn by calling rect/ell/poly/line/limb on a canvas, part by
// part, in a pose built from named parameters. The 3D renderer runs those same draw functions against this
// recorder: rectangles become boxes, ellipses become ellipsoids, thick lines become rounded bars and polygons are
// extruded. Later parts sit slightly in front of earlier ones, exactly as they paint over them in 2D, so the
// result reads as the same creature with chunky, toy-like volume. Coordinates stay in art pixels with y pointing
// up (y_up = -y_art); the renderer places, scales and turns the whole rig.
import type { RigCanvas } from "../../../scripts/pixel-art/rig-types.mjs";

export type Rgb = [number, number, number];
export type Material = { rgb: Rgb; emissive: boolean };

/** Floats per primitive instance: centre xyz, size xyz, rotation about z, rgb, emissive, occlusion. */
export const INSTANCE_FLOATS = 12;

export class FloatList {
  data: Float32Array;
  length = 0;
  constructor(capacity = 1024) { this.data = new Float32Array(capacity); }
  reserve(n: number) {
    if (this.length + n <= this.data.length) return;
    let size = this.data.length * 2;
    while (size < this.length + n) size *= 2;
    const next = new Float32Array(size);
    next.set(this.data.subarray(0, this.length));
    this.data = next;
  }
  push(...values: number[]) { this.reserve(values.length); for (const v of values) this.data[this.length++] = v; }
  view(): Float32Array { return this.data.subarray(0, this.length); }
  reset() { this.length = 0; }
}

/** One recorded pose of a rig. Boxes and spheres are instances; polygons are already-triangulated prisms. */
export type RigFrame = {
  boxes: Float32Array;
  spheres: Float32Array;
  /** Interleaved per vertex: position xyz, normal xyz, rgb, emissive, material (11 floats). */
  mesh: Float32Array;
  /** Art-pixel bounds of everything drawn (y up). */
  bounds: { minX: number; maxX: number; minY: number; maxY: number };
  /** Centres of emissive parts, with their colour, for glow halos and lights: x, y, z, r, g, b, size. */
  glows: Float32Array;
};

export const MESH_FLOATS = 11;
const BLACK: Material = { rgb: [0.05, 0.04, 0.08], emissive: false };

type Pending = { kind: 0 | 1; pid: number; values: number[] };
type PendingPoly = { pid: number; pts: number[][]; depth: number; mat: Material };

/** Ear-clipping triangulation of a simple polygon; falls back to a fan for degenerate input. Returns index triples. */
export function triangulate(pts: number[][]): number[] {
  const n = pts.length;
  if (n < 3) return [];
  let area = 0;
  for (let i = 0; i < n; i++) { const [ax, ay] = pts[i], [bx, by] = pts[(i + 1) % n]; area += ax * by - bx * ay; }
  const ccw = area > 0;
  const idx = [...Array(n).keys()], out: number[] = [];
  const convex = (a: number[], b: number[], c: number[]) => { const cr = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]); return ccw ? cr > 1e-9 : cr < -1e-9; };
  const inside = (p: number[], a: number[], b: number[], c: number[]) => {
    const s = (u: number[], v: number[], w: number[]) => (u[0] - w[0]) * (v[1] - w[1]) - (v[0] - w[0]) * (u[1] - w[1]);
    const d1 = s(p, a, b), d2 = s(p, b, c), d3 = s(p, c, a);
    return !((d1 < 0 || d2 < 0 || d3 < 0) && (d1 > 0 || d2 > 0 || d3 > 0));
  };
  let guard = 0;
  while (idx.length > 3 && guard++ < n * n) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const ia = idx[(i + idx.length - 1) % idx.length], ib = idx[i], ic = idx[(i + 1) % idx.length];
      const a = pts[ia], b = pts[ib], c = pts[ic];
      if (!convex(a, b, c)) continue;
      let ear = true;
      for (const j of idx) if (j !== ia && j !== ib && j !== ic && inside(pts[j], a, b, c)) { ear = false; break; }
      if (!ear) continue;
      out.push(ia, ib, ic);
      idx.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (idx.length === 3) out.push(idx[0], idx[1], idx[2]);
  else if (idx.length > 3) for (let i = 1; i + 1 < idx.length; i++) out.push(idx[0], idx[i], idx[i + 1]);
  return out;
}

export class RigRecorder implements RigCanvas {
  readonly w: number;
  readonly h: number;
  readonly floor: number;
  readonly cx: number;
  private pid = 0;
  private prims: Pending[] = [];
  private polys: PendingPoly[] = [];
  private mats: Record<string, Material> = {};
  private boxes = new FloatList(2048);
  private spheres = new FloatList(2048);
  private mesh = new FloatList(4096);
  private glows = new FloatList(256);

  constructor(size: number) {
    this.w = size; this.h = size; this.floor = size - 3; this.cx = size / 2;
  }

  /** Starts a new recording with this material table. */
  begin(mats: Record<string, Material>): this {
    this.mats = mats; this.pid = 0; this.prims = []; this.polys = [];
    return this;
  }

  private mat(name: string | null): Material | null {
    if (name === null) return null;
    return this.mats[name] ?? BLACK;
  }

  private prim(kind: 0 | 1, mat: Material | null, x: number, y: number, sx: number, sy: number, sz: number, rot: number) {
    if (!mat || !(sx > 0) || !(sy > 0)) return;
    this.prims.push({ kind, pid: this.pid, values: [x, -y, 0, sx, sy, sz, rot, mat.rgb[0], mat.rgb[1], mat.rgb[2], mat.emissive ? 1 : 0, 1] });
  }

  part(): this { this.pid++; return this; }
  px(x: number, y: number, mat: string | null): this { this.prim(0, this.mat(mat), x + 0.5, y + 0.5, 1, 1, 1, 0); return this; }
  rect(x: number, y: number, w: number, h: number, mat: string | null): this {
    if (w < 0) { x += w; w = -w; }
    if (h < 0) { y += h; h = -h; }
    this.prim(0, this.mat(mat), x + w / 2, y + h / 2, Math.max(0.6, w), Math.max(0.6, h), Math.min(7, Math.max(1, Math.min(w, h))) * 0.9, 0);
    return this;
  }
  srect(cx: number, y: number, hw: number, h: number, mat: string | null): this { return this.rect(cx - hw, y, hw * 2, h, mat); }
  ell(cx: number, cy: number, rx: number, ry: number, mat: string | null): this {
    rx = Math.abs(rx); ry = Math.abs(ry);
    this.prim(1, this.mat(mat), cx, cy, Math.max(0.4, rx), Math.max(0.4, ry), Math.max(0.4, Math.min(rx, ry)), 0);
    return this;
  }
  poly(pts: number[][], mat: string | null): this {
    const m = this.mat(mat);
    if (!m || pts.length < 3) return this;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y] of pts) { minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
    const depth = Math.min(5, Math.max(1, Math.min(maxX - minX, maxY - minY) * 0.5));
    this.polys.push({ pid: this.pid, pts: pts.map(([x, y]) => [x, -y]), depth, mat: m });
    return this;
  }
  line(x0: number, y0: number, x1: number, y1: number, mat: string | null, t0 = 1, t1 = t0): this {
    const m = this.mat(mat);
    if (!m) return this;
    const dx = x1 - x0, dy = y1 - y0, len = Math.hypot(dx, dy), t = Math.max(1, (t0 + t1) / 2);
    if (len < 0.05) { this.prim(t > 2 ? 1 : 0, m, x0, y0, t / (t > 2 ? 2 : 1), t / (t > 2 ? 2 : 1), t / (t > 2 ? 2 : 1), 0); return this; }
    this.prim(0, m, (x0 + x1) / 2, (y0 + y1) / 2, len, t, Math.max(1, t * 0.9), Math.atan2(-dy, dx));
    if (Math.max(t0, t1) > 2) {
      this.prim(1, m, x0, y0, t0 / 2, t0 / 2, t0 / 2, 0);
      this.prim(1, m, x1, y1, t1 / 2, t1 / 2, t1 / 2, 0);
    }
    return this;
  }
  limb(x0: number, y0: number, x1: number, y1: number, l1: number, l2: number, mat: string | null, t0: number, t1 = t0, bend = 1, t2 = t1): number[] {
    // The same two-bone solve as the pixel engine, so elbows and knees bend the same way.
    let dx = x1 - x0, dy = y1 - y0, d = Math.hypot(dx, dy) || 0.001;
    const max = l1 + l2 - 0.01;
    if (d > max) { x1 = x0 + (dx / d) * max; y1 = y0 + (dy / d) * max; dx = x1 - x0; dy = y1 - y0; d = max; }
    const a = (l1 * l1 - l2 * l2 + d * d) / (2 * d), hh = Math.sqrt(Math.max(0, l1 * l1 - a * a));
    const ex = x0 + (dx / d) * a - (dy / d) * hh * bend, ey = y0 + (dy / d) * a + (dx / d) * hh * bend;
    this.line(x0, y0, ex, ey, mat, t0, t1);
    this.line(ex, ey, x1, y1, mat, t1, t2);
    return [ex, ey];
  }

  /** Lays the recorded parts out front to back and returns the frame's buffers (valid until the next finish()). */
  finish(): RigFrame {
    const parts = Math.max(1, this.pid);
    const dz = Math.min(0.35, Math.max(0.05, 7 / parts)), mid = (parts + 1) / 2;
    const zOf = (pid: number) => (pid - mid) * dz;
    this.boxes.reset(); this.spheres.reset(); this.mesh.reset(); this.glows.reset();
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    // Each part's front face sits on its layer and its depth extends backwards, so whatever a later part draws is
    // always in front of what earlier parts drew, exactly as it paints over them in 2D.
    // Parts laid down early sit behind the rest; they get a little ambient occlusion so the body reads in depth.
    const occlusion = (pid: number) => 0.62 + 0.38 * Math.min(1, pid / Math.max(1, parts * 0.8));
    for (const p of this.prims) {
      const v = p.values;
      v[2] = zOf(p.pid) - (p.kind === 0 ? v[5] / 2 : v[5]);
      v[11] = occlusion(p.pid);
      (p.kind === 0 ? this.boxes : this.spheres).push(...v);
      const r = p.kind === 0 ? Math.max(v[3], v[4]) / 2 : Math.max(v[3], v[4]);
      minX = Math.min(minX, v[0] - r); maxX = Math.max(maxX, v[0] + r); minY = Math.min(minY, v[1] - r); maxY = Math.max(maxY, v[1] + r);
      if (v[10] > 0) this.glows.push(v[0], v[1], v[2], v[7], v[8], v[9], Math.max(v[3], v[4]) * (p.kind === 0 ? 0.5 : 1));
    }
    for (const poly of this.polys) {
      const half = poly.depth / 2, z = zOf(poly.pid) - half, { rgb, emissive } = poly.mat, e = emissive ? 1 : 0;
      const tris = triangulate(poly.pts);
      if (tris.length === 0) continue;
      let area = 0;
      for (let i = 0; i < poly.pts.length; i++) { const [ax, ay] = poly.pts[i], [bx, by] = poly.pts[(i + 1) % poly.pts.length]; area += ax * by - bx * ay; }
      const flip = area < 0;
      const ao = emissive ? 1 : 0.62 + 0.38 * Math.min(1, poly.pid / Math.max(1, parts * 0.8));
      const vert = (x: number, y: number, zz: number, nx: number, ny: number, nz: number) => this.mesh.push(x, y, zz, nx, ny, nz, rgb[0] * ao, rgb[1] * ao, rgb[2] * ao, e, 0);
      for (let i = 0; i < tris.length; i += 3) {
        const a = poly.pts[tris[i]], b = poly.pts[tris[i + 1]], c = poly.pts[tris[i + 2]];
        const [p, q] = flip ? [c, b] : [b, c];
        vert(a[0], a[1], z + half, 0, 0, 1); vert(p[0], p[1], z + half, 0, 0, 1); vert(q[0], q[1], z + half, 0, 0, 1);
        vert(a[0], a[1], z - half, 0, 0, -1); vert(q[0], q[1], z - half, 0, 0, -1); vert(p[0], p[1], z - half, 0, 0, -1);
      }
      const n = poly.pts.length;
      let cxp = 0, cyp = 0;
      for (const [x, y] of poly.pts) { cxp += x / n; cyp += y / n; minX = Math.min(minX, x); maxX = Math.max(maxX, x); minY = Math.min(minY, y); maxY = Math.max(maxY, y); }
      for (let i = 0; i < n; i++) {
        let [ax, ay] = poly.pts[i], [bx, by] = poly.pts[(i + 1) % n];
        if (flip) [ax, ay, bx, by] = [bx, by, ax, ay];
        const ex = bx - ax, ey = by - ay, l = Math.hypot(ex, ey) || 1, nx = ey / l, ny = -ex / l;
        vert(ax, ay, z + half, nx, ny, 0); vert(ax, ay, z - half, nx, ny, 0); vert(bx, by, z - half, nx, ny, 0);
        vert(ax, ay, z + half, nx, ny, 0); vert(bx, by, z - half, nx, ny, 0); vert(bx, by, z + half, nx, ny, 0);
      }
      if (emissive) this.glows.push(cxp, cyp, z, rgb[0], rgb[1], rgb[2], Math.max(maxX - minX, maxY - minY) * 0.35);
    }
    if (minX === Infinity) { minX = maxX = this.cx; minY = maxY = -this.floor; }
    return { boxes: this.boxes.view(), spheres: this.spheres.view(), mesh: this.mesh.view(), glows: this.glows.view(), bounds: { minX, maxX, minY, maxY } };
  }
}
