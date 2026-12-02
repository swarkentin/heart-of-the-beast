// Glowing particle effects for the 3D view (ADR 0044). The same effect kinds the pixel FX layer draws (fx/render.ts)
// - sparks, slashes, bolts, waves, heals, drains, clouds - become bursts and trails of soft additive particles with
// a flash of light, in the same element colours (fx/elements.ts). Everything here is plain data and arithmetic so
// it can be unit-tested; the renderer only draws `particles` and `lights`.
import type { Element } from "../fx/elements.ts";
import { ELEMENT_COLORS } from "../fx/elements.ts";
import type { FxKind } from "../fx/render.ts";
import { add, lerp3, normalize, scale, sub, type Vec3 } from "./math.ts";
import { hexRgb } from "./colors.ts";

export type Rgb = [number, number, number];

export type Particle = {
  p: Vec3; v: Vec3; age: number; life: number;
  size: number; grow: number; color: Rgb; alpha: number; drag: number; gravity: number;
};

export type Light = { p: Vec3; color: Rgb; intensity: number; age: number; life: number };

/** Camera axes, so screen-facing effects (slash arcs, crosses) are drawn across the view. */
export type Axes = { right: Vec3; up: Vec3; forward: Vec3 };

export type Emitter = {
  kind: FxKind; el: Element; from: Vec3; to: Vec3; age: number; dur: number; power: number; seed: number; axes: Axes;
  /** Scale of the effect in world units (about one enemy's width). */
  unit: number; done: boolean; state: Record<string, number>;
};

const MAX_PARTICLES = 2400;

function rand(seed: number): () => number {
  let a = seed >>> 0 || 1;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export class ParticleSystem {
  particles: Particle[] = [];
  lights: Light[] = [];
  emitters: Emitter[] = [];
  private seq = 1;
  private rnd = rand(7);

  palette(el: Element): { core: Rgb; mid: Rgb; edge: Rgb; dark: Rgb } {
    const c = ELEMENT_COLORS[el] ?? ELEMENT_COLORS.physical;
    return { core: hexRgb(c.core), mid: hexRgb(c.mid), edge: hexRgb(c.edge), dark: hexRgb(c.dark) };
  }

  emit(kind: FxKind, el: Element, from: Vec3, to: Vec3 | undefined, dur: number, power: number, axes: Axes, unit: number) {
    this.emitters.push({ kind, el, from, to: to ?? from, age: 0, dur: dur / 1000, power: Math.max(1, Math.min(5, power)), seed: this.seq++, axes, unit, done: false, state: {} });
  }

  spawn(p: Vec3, v: Vec3, life: number, size: number, color: Rgb, opts: Partial<Pick<Particle, "grow" | "alpha" | "drag" | "gravity">> = {}) {
    if (this.particles.length >= MAX_PARTICLES) this.particles.shift();
    this.particles.push({ p: [...p] as Vec3, v: [...v] as Vec3, age: 0, life, size, grow: opts.grow ?? 0, color, alpha: opts.alpha ?? 1, drag: opts.drag ?? 1.5, gravity: opts.gravity ?? 0 });
  }

  flash(p: Vec3, color: Rgb, intensity: number, life: number) {
    this.lights.push({ p: [...p] as Vec3, color, intensity, age: 0, life });
    if (this.lights.length > 6) this.lights.shift();
  }

  private r(): number { return this.rnd(); }
  /** A random direction, biased toward `bias` if given. */
  private dir(bias?: Vec3, spread = 1): Vec3 {
    const d: Vec3 = [this.r() * 2 - 1, this.r() * 2 - 1, this.r() * 2 - 1];
    return normalize(bias ? add(scale(normalize(d), spread), bias) : d);
  }

  private burst(at: Vec3, n: number, speed: number, life: number, size: number, colors: Rgb[], opts: { gravity?: number; bias?: Vec3; spread?: number; drag?: number } = {}) {
    for (let i = 0; i < n; i++) {
      const sp = speed * (0.4 + this.r() * 0.8);
      this.spawn(at, scale(this.dir(opts.bias, opts.spread ?? 1), sp), life * (0.6 + this.r() * 0.6), size * (0.6 + this.r() * 0.7), colors[i % colors.length], { gravity: opts.gravity ?? 0, drag: opts.drag ?? 2.2, grow: -size * 0.6 });
    }
  }

  private stepEmitter(e: Emitter, dt: number) {
    const t0 = e.age / e.dur;
    e.age += dt;
    const t = Math.min(1, e.age / e.dur), k = e.power, u = e.unit, pal = this.palette(e.el), { right, up, forward } = e.axes;
    const once = (key: string, at: number, fn: () => void) => { if (!e.state[key] && t >= at) { e.state[key] = 1; fn(); } };
    const along = (from: number, to: number, fn: (f: number) => void, per = 1) => {
      // Emits along a progress window, a few particles per step, so trails stay even at any frame rate.
      const a = Math.max(from, t0), b = Math.min(to, t);
      if (b <= a) return;
      const n = Math.ceil(((b - a) / (to - from)) * 40 * per);
      for (let i = 0; i < n; i++) fn((a + ((b - a) * (i + this.r())) / n - from) / (to - from));
    };
    switch (e.kind) {
      case "spark":
        once("b", 0, () => { this.burst(e.from, 18 + k * 6, 3.2 * u, 0.45, 0.16 * u, [pal.core, pal.mid, pal.edge]); this.flash(e.from, pal.mid, 1.4 + k * 0.3, 0.25); });
        break;
      case "slash": case "claw": {
        const lines = e.kind === "claw" ? 3 : 1;
        once("l", 0.15, () => this.flash(e.from, pal.mid, 1.2 + k * 0.3, 0.3));
        along(0, 0.55, (f) => {
          for (let j = 0; j < lines; j++) {
            const off = (j - (lines - 1) / 2) * 0.28 * u;
            const a = -0.9 + f * 1.8, swing = add(scale(right, a * 0.75 * u + off), scale(up, (-a * 0.75 + Math.sin(f * Math.PI) * 0.25) * u));
            const p = add(add(e.from, swing), scale(forward, -0.3 * u));
            this.spawn(p, scale(this.dir(), 0.25 * u), 0.32, (0.12 + 0.02 * k) * u, f < 0.5 ? pal.core : pal.mid, { drag: 3, grow: -0.1 * u });
          }
        }, 1.3);
        once("s", 0.35, () => this.burst(e.from, 10 + k * 4, 2 * u, 0.4, 0.1 * u, [pal.mid, pal.edge], { gravity: -2 }));
        break;
      }
      case "impact":
        once("b", 0, () => {
          this.flash(e.from, pal.mid, 2 + k * 0.4, 0.35);
          for (let i = 0; i < 36 + k * 8; i++) {
            const a = (i / 36) * Math.PI * 2 + this.r() * 0.2, d: Vec3 = [Math.cos(a), 0.25 + this.r() * 0.9, Math.sin(a)];
            this.spawn(add(e.from, [0, 0.05, 0]), scale(d, (1.5 + this.r() * 2.5) * u), 0.7, 0.14 * u, i % 3 ? pal.edge : pal.dark, { gravity: -9 * u, drag: 1.2 });
          }
        });
        along(0, 0.5, (f) => {
          const a = this.r() * Math.PI * 2, rr = (0.3 + f * 1.6) * u;
          this.spawn(add(e.from, [Math.cos(a) * rr, 0.06, Math.sin(a) * rr]), [0, 0.4 * u, 0], 0.4, 0.22 * u, pal.mid, { alpha: 0.7, grow: 0.2 * u });
        }, 1.5);
        break;
      case "bolt": {
        const travel = 0.6;
        along(0, travel, (f) => {
          const p = lerp3(e.from, e.to, f);
          const wob = add(scale(right, Math.sin(f * 20 + e.seed) * 0.05 * u), scale(up, Math.cos(f * 17) * 0.05 * u));
          this.spawn(add(p, wob), scale(this.dir(), 0.3 * u), 0.35, (0.24 + 0.04 * k) * u, pal.core, { grow: -0.3 * u });
          this.spawn(add(p, scale(this.dir(), 0.1 * u)), scale(this.dir(), 0.6 * u), 0.5, 0.16 * u, pal.mid, { grow: -0.15 * u });
        }, 2);
        if (t < travel) { const head = lerp3(e.from, e.to, Math.min(1, t / travel)); e.state.hx = head[0]; this.lights.push({ p: head, color: pal.mid, intensity: 1.2, age: 0, life: 0.05 }); }
        once("hit", travel, () => { this.burst(e.to, 22 + k * 6, 3 * u, 0.5, 0.18 * u, [pal.core, pal.mid, pal.edge]); this.flash(e.to, pal.mid, 2.2 + k * 0.3, 0.35); });
        break;
      }
      case "zap": {
        const segs = 9, flicker = Math.floor(e.age * 30);
        if (flicker !== e.state.f && t < 0.7) {
          e.state.f = flicker;
          const rr = rand(e.seed * 97 + flicker);
          let prev = e.from;
          for (let i = 1; i <= segs; i++) {
            const base = lerp3(e.from, e.to, i / segs), jag = i === segs ? [0, 0, 0] as Vec3 : add(scale(right, (rr() - 0.5) * 0.5 * u), scale(up, (rr() - 0.5) * 0.5 * u));
            const p = add(base, jag);
            for (let j = 0; j < 4; j++) this.spawn(lerp3(prev, p, j / 4), [0, 0, 0], 0.08, 0.14 * u, j % 2 ? pal.core : pal.edge, { drag: 0 });
            prev = p;
          }
          this.flash(e.to, pal.edge, 1.8, 0.08);
        }
        once("hit", 0.2, () => this.burst(e.to, 16, 2.5 * u, 0.35, 0.12 * u, [pal.core, pal.mid]));
        break;
      }
      case "wave":
        along(0, 0.8, (f) => {
          const a = this.r() * Math.PI * 2, rr = (0.2 + f * 2.2) * u;
          const p = add(e.from, add(scale(right, Math.cos(a) * rr), scale(up, Math.sin(a) * rr * 0.7)));
          this.spawn(p, scale(normalize(sub(p, e.from)), 0.5 * u), 0.4, 0.16 * u, f < 0.4 ? pal.core : pal.mid, { alpha: 1 - f * 0.6 });
        }, 3);
        once("l", 0, () => this.flash(e.from, pal.mid, 1.6, 0.5));
        break;
      case "shield":
        once("b", 0, () => {
          this.flash(e.from, pal.mid, 1.4, 0.3);
          for (let i = 0; i < 6; i++) for (let j = 0; j < 8; j++) {
            const a0 = (i / 6) * Math.PI * 2 + Math.PI / 6, a1 = ((i + 1) / 6) * Math.PI * 2 + Math.PI / 6, f = j / 8;
            const x = Math.cos(a0) * (1 - f) + Math.cos(a1) * f, y = Math.sin(a0) * (1 - f) + Math.sin(a1) * f;
            this.spawn(add(e.from, add(scale(right, x * 0.7 * u), scale(up, y * 0.7 * u))), scale(forward, -0.3 * u), 0.5, 0.12 * u, hexRgb("#bfe8ff"), { drag: 2 });
          }
        });
        break;
      case "heal":
        along(0, 0.7, () => {
          const off = add(scale(right, (this.r() - 0.5) * 1.2 * u), scale(forward, (this.r() - 0.5) * 0.6 * u));
          this.spawn(add(e.from, add(off, scale(up, -0.4 * u))), scale(up, (0.8 + this.r()) * u), 0.9, 0.13 * u, this.r() > 0.5 ? pal.core : pal.mid, { drag: 0.5 });
        }, 1);
        once("l", 0, () => this.flash(e.from, pal.mid, 1.2, 0.6));
        break;
      case "drain":
        along(0, 0.75, (f) => {
          for (let j = 0; j < 3; j++) {
            const ff = Math.max(0, f - j * 0.08), p = lerp3(e.from, e.to, ff);
            const wob = add(scale(right, Math.sin(ff * 9 + j * 2) * 0.35 * u), scale(up, Math.cos(ff * 7 + j) * 0.25 * u + Math.sin(ff * Math.PI) * 0.4 * u));
            this.spawn(add(p, wob), [0, 0, 0], 0.4, 0.13 * u, j === 0 ? pal.core : pal.mid, { drag: 0, grow: -0.2 * u });
          }
        }, 1.5);
        break;
      case "summon":
        along(0, 0.6, () => {
          const a = this.r() * Math.PI * 2, rr = 0.9 * u;
          this.spawn(add(e.from, [Math.cos(a) * rr, 0.05, Math.sin(a) * rr * 0.6]), [0, 0, 0], 0.5, 0.12 * u, pal.edge, { drag: 0 });
        }, 3);
        along(0.2, 1, () => this.spawn(add(e.from, [(this.r() - 0.5) * 1.4 * u, 0.1, (this.r() - 0.5) * 0.8 * u]), [0, (1 + this.r()) * u, 0], 0.8, 0.12 * u, pal.core, { drag: 0.3 }), 1);
        once("l", 0, () => this.flash(add(e.from, [0, 0.3, 0]), pal.mid, 1.8, 0.8));
        break;
      case "cloud":
        along(0, 0.6, () => {
          this.spawn(add(e.from, scale(this.dir(), 0.4 * u)), scale(this.dir(), 0.5 * u), 1.1, 0.4 * u, this.r() > 0.5 ? pal.edge : pal.dark, { alpha: 0.35, grow: 0.6 * u, drag: 1 });
        }, 1);
        break;
      case "cross":
        once("b", 0, () => {
          for (let i = 0; i < 14; i++) {
            const f = i / 13 - 0.5;
            this.spawn(add(e.from, add(scale(right, f * 1.1 * u), scale(up, f * 1.1 * u))), [0, 0, 0], 0.45, 0.12 * u, pal.core, { drag: 0 });
            this.spawn(add(e.from, add(scale(right, f * 1.1 * u), scale(up, -f * 1.1 * u))), [0, 0, 0], 0.45, 0.12 * u, pal.core, { drag: 0 });
          }
          this.flash(e.from, pal.mid, 1.5, 0.3);
        });
        break;
      case "shards":
        along(0, 0.5, () => this.spawn(add(e.from, add(scale(right, (this.r() - 0.5) * 1.2 * u), scale(up, -0.6 * u))), add(scale(up, (2 + this.r() * 2) * u), scale(this.dir(), 0.4 * u)), 0.6, 0.12 * u, this.r() > 0.4 ? pal.core : pal.mid, { gravity: -3 * u, drag: 1 }), 1.5);
        once("l", 0, () => this.flash(e.from, pal.mid, 1.6, 0.5));
        break;
      default:
        // smear, charge, flare, ward and screenHit belong to the first-person arms and the screen frame, which the
        // 2D overlay still draws; anything else gets a plain spark.
        once("b", 0, () => this.burst(e.from, 12, 2 * u, 0.4, 0.12 * u, [pal.core, pal.mid]));
    }
    if (t >= 1) e.done = true;
  }

  /** Advances everything by dt seconds. */
  update(dt: number) {
    for (const e of this.emitters) this.stepEmitter(e, dt);
    this.emitters = this.emitters.filter((e) => !e.done);
    for (const p of this.particles) {
      p.age += dt;
      const d = Math.exp(-p.drag * dt);
      p.v = [p.v[0] * d, p.v[1] * d + p.gravity * dt, p.v[2] * d];
      p.p = [p.p[0] + p.v[0] * dt, p.p[1] + p.v[1] * dt, p.p[2] + p.v[2] * dt];
      if (p.gravity < 0 && p.p[1] < 0.02) { p.p[1] = 0.02; p.v = [p.v[0] * 0.5, -p.v[1] * 0.25, p.v[2] * 0.5]; }
    }
    this.particles = this.particles.filter((p) => p.age < p.life);
    for (const l of this.lights) l.age += dt;
    this.lights = this.lights.filter((l) => l.age < l.life);
  }

  clear() { this.particles = []; this.lights = []; this.emitters = []; }
}
