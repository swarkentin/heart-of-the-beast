// Skill signatures in the 3D scene (ADR 0046): each adventurer skill plays as its own effect - a meteor that falls
// out of the dark and craters the floor, arrows you can see in flight, a slash that leaves a ribbon of light, a
// dome over the party - and each grows with the skill's rank. Effects are built every frame from simple world-space
// geometry: solid pieces (rock, arrows, blades, ice, debris) drawn with the scene's lighting, glowing geometry
// (ribbons, beams, rings, domes) drawn additively, particles and flashes of light from the shared particle system,
// smoke, and decals on the floor. No game logic: the combat stage says what lands where and when.
import { FloatList, MESH_FLOATS } from "./extrude.ts";
import { add, cross, lerp3, normalize, scale, sub, type Vec3 } from "./math.ts";
import { ParticleSystem, type Axes } from "./particles.ts";
import type { Sprite } from "./renderer.ts";
import { palette, SOUND_OF, type Palette, type Rgb, type Signature, type SoundKind } from "./signatures.ts";

/** What an effect can ask of the world: camera moves, a moment of hit-stop, sound. */
export type FxHost = {
  shake: (strength: number) => void;
  beat: (at: Vec3, zoom: number, ms: number) => void;
  hitstop: (ms: number) => void;
  sound: (kind: SoundKind, phase: "cast" | "impact", rank: number) => void;
};

export type SkillFxSpec = {
  sig: Signature;
  rank: number;
  /** Seconds (world clock) when the hit lands; party effects use it as their moment too. */
  impactAt: number;
  /** Seconds of flight or wind-up before the impact. */
  lead: number;
  from: Vec3;
  /** The target's centre (enemy chest, or the ally), and where it stands. */
  to: Vec3;
  ground: Vec3;
  /** For chained hits (chain lightning): the previous target. */
  chainFrom?: Vec3;
  critical?: boolean;
  /** The first-person view: party effects are drawn in front of the camera rather than around a body. */
  firstPerson: boolean;
  seed: number;
};

type Chunk = { p: Vec3; v: Vec3; size: number; spin: number; color: Rgb; emissive: boolean };

type Live = SkillFxSpec & { pal: Palette; once: Set<string>; chunks: Chunk[]; done: boolean; extra: Vec3[] };

const UP: Vec3 = [0, 1, 0];
const clamp01 = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (x: number) => { const t = clamp01(x); return t * t * (3 - 2 * t); };
const mixRgb = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const rand = (seed: number) => { let a = seed >>> 0 || 7; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

/** How long each signature lingers after its impact (seconds). */
const AFTER: Partial<Record<Signature["kind"], number>> = { meteor: 2.6, volley: 1.6, frost: 1.8, flame: 1.6, poison: 1.6, holy: 1.1, quake: 1.6, mark: 2.2, sigil: 2.0, dome: 2.0, shield: 1.4, heal: 1.6, empower: 1.5, timewarp: 1.8, resurrect: 2.2, smoke: 1.4, stampede: 1.3 };

export class SkillEffects {
  private live: Live[] = [];
  /** Built each frame. */
  readonly glow = new FloatList(16384);
  readonly solids = new FloatList(16384);
  smoke: Sprite[] = [];
  decals: Sprite[] = [];
  rings: Sprite[] = [];

  private particles: ParticleSystem;
  private host: FxHost;

  constructor(particles: ParticleSystem, host: FxHost) {
    this.particles = particles;
    this.host = host;
  }

  start(spec: SkillFxSpec) {
    this.live.push({ ...spec, rank: Math.max(1, Math.min(5, spec.rank)), pal: palette(spec.sig.palette), once: new Set(), chunks: [], done: false, extra: [] });
  }

  clear() { this.live = []; }
  get active() { return this.live.length; }

  /** Advances and rebuilds every effect for time `now` (seconds); dt is the (hit-stop scaled) step. */
  update(now: number, dt: number, eye: Vec3, axes: Axes) {
    this.glow.reset(); this.solids.reset(); this.smoke = []; this.decals = []; this.rings = [];
    for (const fx of this.live) {
      const t = now - fx.impactAt;
      if (t < -fx.lead) continue;
      this.step(fx, t, dt, eye, axes);
      if (t > (AFTER[fx.sig.kind] ?? 0.9) + (fx.rank >= 5 ? 0.5 : 0)) fx.done = true;
    }
    this.live = this.live.filter((fx) => !fx.done);
  }

  // ---- geometry helpers --------------------------------------------------------------------------------------------

  private gv(p: Vec3, c: Rgb, a: number, edge: number) { this.glow.push(p[0], p[1], p[2], c[0], c[1], c[2], a, edge); }

  /** A glowing ribbon along points, `width` across `side` (per point or fixed), brightness per point. */
  private ribbon(points: Vec3[], side: Vec3 | Vec3[], width: (i: number) => number, color: (i: number) => Rgb, alpha: (i: number) => number) {
    for (let i = 0; i + 1 < points.length; i++) {
      const s0 = Array.isArray(side[0]) ? (side as Vec3[])[i] : side as Vec3, s1 = Array.isArray(side[0]) ? (side as Vec3[])[i + 1] : side as Vec3;
      const a0 = add(points[i], scale(s0, -width(i))), b0 = add(points[i], scale(s0, width(i)));
      const a1 = add(points[i + 1], scale(s1, -width(i + 1))), b1 = add(points[i + 1], scale(s1, width(i + 1)));
      const c0 = color(i), c1 = color(i + 1), al0 = alpha(i), al1 = alpha(i + 1);
      this.gv(a0, c0, al0, -1); this.gv(b0, c0, al0, 1); this.gv(b1, c1, al1, 1);
      this.gv(a0, c0, al0, -1); this.gv(b1, c1, al1, 1); this.gv(a1, c1, al1, -1);
    }
  }

  /** A glowing ring (annulus) in the plane with normal `n`. */
  private ring(c: Vec3, n: Vec3, radius: number, width: number, color: Rgb, alpha: number, seg = 40) {
    const u = normalize(Math.abs(n[1]) > 0.9 ? cross(n, [1, 0, 0]) : cross(n, UP)), v = cross(n, u);
    const at = (a: number, r: number): Vec3 => add(c, add(scale(u, Math.cos(a) * r), scale(v, Math.sin(a) * r)));
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * Math.PI * 2, a1 = ((i + 1) / seg) * Math.PI * 2;
      const i0 = at(a0, radius - width), o0 = at(a0, radius + width), i1 = at(a1, radius - width), o1 = at(a1, radius + width);
      this.gv(i0, color, alpha, -1); this.gv(o0, color, alpha, 1); this.gv(o1, color, alpha, 1);
      this.gv(i0, color, alpha, -1); this.gv(o1, color, alpha, 1); this.gv(i1, color, alpha, -1);
    }
  }

  /** A vertical beam of light, facing the camera. */
  private beam(base: Vec3, height: number, radius: number, color: Rgb, alpha: number, eye: Vec3) {
    const side = normalize(cross(UP, sub(eye, base)));
    const pts: Vec3[] = [0, 0.25, 0.5, 0.75, 1].map((f) => add(base, [0, f * height, 0]));
    this.ribbon(pts, side, () => radius, () => color, (i) => alpha * (i === 4 ? 0 : 1 - i * 0.12));
  }

  /** A dome of light, brightest at its rim as seen from the eye. */
  private dome(c: Vec3, radius: number, color: Rgb, alpha: number, eye: Vec3, ripple: number) {
    const segU = 28, segV = 9;
    const pt = (i: number, j: number): [Vec3, number] => {
      const th = (i / segU) * Math.PI * 2, ph = (j / segV) * (Math.PI / 2);
      const n: Vec3 = [Math.cos(th) * Math.cos(ph), Math.sin(ph), Math.sin(th) * Math.cos(ph)];
      const r = radius * (1 + Math.sin(ph * 6 - ripple) * 0.015);
      const p = add(c, scale(n, r));
      const view = normalize(sub(eye, p));
      const fres = Math.pow(1 - Math.abs(n[0] * view[0] + n[1] * view[1] + n[2] * view[2]), 2.2);
      const hex = 0.75 + 0.25 * Math.sin(th * 18 + ph * 10 + ripple * 2) * Math.sin(ph * 14 - ripple);
      return [p, alpha * (0.15 + fres) * hex];
    };
    for (let j = 0; j < segV; j++) for (let i = 0; i < segU; i++) {
      const [a, aa] = pt(i, j), [b, ba] = pt(i + 1, j), [cc, ca] = pt(i + 1, j + 1), [d, da] = pt(i, j + 1);
      this.gv(a, color, aa, 0); this.gv(b, color, ba, 0); this.gv(cc, color, ca, 0);
      this.gv(a, color, aa, 0); this.gv(cc, color, ca, 0); this.gv(d, color, da, 0);
    }
  }

  /** A jagged bolt of lightning from a to b. */
  private bolt(a: Vec3, b: Vec3, seed: number, width: number, color: Rgb, alpha: number, eye: Vec3) {
    const r = rand(seed), n = 10, pts: Vec3[] = [];
    const dir = normalize(sub(b, a)), side = normalize(cross(dir, sub(eye, a))), len = Math.hypot(...sub(b, a));
    for (let i = 0; i <= n; i++) {
      const f = i / n, jag = i === 0 || i === n ? 0 : (r() - 0.5) * len * 0.12;
      pts.push(add(lerp3(a, b, f), add(scale(side, jag), [0, (r() - 0.5) * len * 0.05, 0])));
    }
    this.ribbon(pts, side, () => width * 2.2, () => color, () => alpha * 0.35);
    this.ribbon(pts, side, () => width, () => [1, 1, 1], () => alpha);
  }

  /** A solid box in world space along axes u, v, w (unit), sized s. */
  private box(c: Vec3, u: Vec3, v: Vec3, w: Vec3, s: Vec3, rgb: Rgb, emissive: boolean) {
    const e = emissive ? 1 : 0;
    const corner = (x: number, y: number, z: number): Vec3 => add(c, add(scale(u, x * s[0] / 2), add(scale(v, y * s[1] / 2), scale(w, z * s[2] / 2))));
    const faces: [Vec3, Vec3[]][] = [
      [w, [corner(-1, -1, 1), corner(1, -1, 1), corner(1, 1, 1), corner(-1, 1, 1)]],
      [scale(w, -1), [corner(1, -1, -1), corner(-1, -1, -1), corner(-1, 1, -1), corner(1, 1, -1)]],
      [u, [corner(1, -1, 1), corner(1, -1, -1), corner(1, 1, -1), corner(1, 1, 1)]],
      [scale(u, -1), [corner(-1, -1, -1), corner(-1, -1, 1), corner(-1, 1, 1), corner(-1, 1, -1)]],
      [v, [corner(-1, 1, 1), corner(1, 1, 1), corner(1, 1, -1), corner(-1, 1, -1)]],
      [scale(v, -1), [corner(-1, -1, -1), corner(1, -1, -1), corner(1, -1, 1), corner(-1, -1, 1)]],
    ];
    for (const [n, q] of faces) for (const i of [0, 1, 2, 0, 2, 3]) this.solids.push(q[i][0], q[i][1], q[i][2], n[0], n[1], n[2], rgb[0], rgb[1], rgb[2], e, 0);
  }

  /** A box pointing along `dir`, spun by `roll`. */
  private pointed(c: Vec3, dir: Vec3, roll: number, s: Vec3, rgb: Rgb, emissive: boolean) {
    const w = normalize(dir), base = normalize(Math.abs(w[1]) > 0.95 ? cross(w, [1, 0, 0]) : cross(w, UP)), b2 = cross(w, base);
    const u = add(scale(base, Math.cos(roll)), scale(b2, Math.sin(roll))), v = cross(w, u);
    this.box(c, u, v, w, s, rgb, emissive);
  }

  private arrowAt(p: Vec3, dir: Vec3, size: number, shaft: Rgb, glowing: boolean, tint: Rgb) {
    const d = normalize(dir);
    this.pointed(p, d, 0, [0.035 * size, 0.035 * size, 0.9 * size], shaft, false);
    this.pointed(add(p, scale(d, 0.47 * size)), d, Math.PI / 4, [0.09 * size, 0.09 * size, 0.14 * size], glowing ? tint : [0.75, 0.75, 0.8], glowing);
    for (const roll of [0, Math.PI / 2]) this.pointed(add(p, scale(d, -0.4 * size)), d, roll, [0.16 * size, 0.01 * size, 0.16 * size], glowing ? mixRgb(tint, [1, 1, 1], 0.3) : [0.85, 0.82, 0.75], glowing);
  }

  private rock(c: Vec3, r: number, spin: number, seed: number, hot: Rgb, heat: number) {
    const rr = rand(seed);
    for (let i = 0; i < 6; i++) {
      const off: Vec3 = [(rr() - 0.5) * r * 0.7, (rr() - 0.5) * r * 0.7, (rr() - 0.5) * r * 0.7];
      const d = normalize([Math.sin(spin + i), Math.cos(spin * 0.7 + i * 2), Math.sin(spin * 1.3 - i)]);
      this.pointed(add(c, off), d, spin * (i % 2 ? 1 : -1) + i, [r * (0.8 + rr() * 0.5), r * (0.7 + rr() * 0.4), r * (0.8 + rr() * 0.5)], mixRgb([0.22, 0.17, 0.15], hot, heat * 0.4), false);
    }
    this.pointed(c, [0, 1, 0], spin, [r * 1.05, r * 1.05, r * 1.05], hot, true);
  }

  private chunksBurst(fx: Live, at: Vec3, n: number, speed: number, size: number, color: Rgb, emissive = false) {
    const r = rand(fx.seed * 31 + fx.chunks.length);
    for (let i = 0; i < n; i++) {
      const a = r() * Math.PI * 2, up = 0.4 + r() * 0.9;
      fx.chunks.push({ p: [...at] as Vec3, v: [Math.cos(a) * speed * (0.4 + r()), up * speed * 1.3, -Math.abs(Math.sin(a)) * speed * (0.4 + r())], size: size * (0.5 + r()), spin: r() * 6, color: mixRgb(color, [0.1, 0.08, 0.07], r() * 0.5), emissive });
    }
  }

  private stepChunks(fx: Live, dt: number) {
    for (const c of fx.chunks) {
      c.v = [c.v[0] * 0.99, c.v[1] - 14 * dt, c.v[2] * 0.99];
      c.p = add(c.p, scale(c.v, dt));
      if (c.p[1] < c.size / 2) { c.p[1] = c.size / 2; c.v = [c.v[0] * 0.5, Math.abs(c.v[1]) * 0.3, c.v[2] * 0.5]; }
      c.spin += dt * Math.hypot(...c.v) * 2;
      this.pointed(c.p, [Math.sin(c.spin), Math.cos(c.spin), 0.3], c.spin, [c.size, c.size * 0.8, c.size * 0.9], c.color, c.emissive);
    }
  }

  /** A flash of light; kept modest so several effects at once light the room without washing it out. */
  private flash(at: Vec3, color: Rgb, intensity: number, life: number) { this.particles.flash(at, color, intensity * 0.55, life); }

  private once(fx: Live, key: string, when: boolean, fn: () => void) { if (when && !fx.once.has(key)) { fx.once.add(key); fn(); } }

  /** A burst of glowing particles. */
  private burst(at: Vec3, n: number, speed: number, life: number, size: number, colors: Rgb[], gravity = 0, seed = 1) {
    const r = rand(seed);
    for (let i = 0; i < n; i++) {
      const d = normalize([r() * 2 - 1, r() * 2 - 1, r() * 2 - 1]);
      this.particles.spawn(at, scale(d, speed * (0.3 + r() * 0.9)), life * (0.6 + r() * 0.7), size * (0.6 + r() * 0.8), colors[i % colors.length], { gravity, drag: 2, grow: -size * 0.8 });
    }
  }

  private smokePuff(at: Vec3, size: number, alpha: number, color: Rgb = [0.12, 0.1, 0.1]) { this.smoke.push({ p: at, size, color, alpha }); }

  // ---- the signatures ----------------------------------------------------------------------------------------------

  private step(fx: Live, t: number, dt: number, eye: Vec3, axes: Axes) {
    const { sig, rank: p, pal, to, ground, from } = fx;
    const big = sig.big ? 1.35 : 1, k = (0.75 + p * 0.12) * big, hot = p >= 5 ? mixRgb(pal.core, [1, 1, 1], 0.5) : pal.core;
    const impact = t >= 0, after = Math.max(0, t), pre = clamp01((t + fx.lead) / Math.max(0.001, fx.lead));
    const dir = normalize(sub(to, from));
    this.once(fx, "cast", true, () => this.host.sound(SOUND_OF[sig.kind], "cast", p));
    const land = (shake: number, zoom: number) => this.once(fx, "land", impact, () => {
      this.host.shake(shake * (fx.critical ? 1.5 : 1));
      this.host.beat(to, zoom + (fx.critical ? 0.02 : 0), 380 + p * 40);
      if (p >= 4 || fx.critical) this.host.hitstop(p >= 5 ? 110 : 60);
    });
    this.stepChunks(fx, dt);

    switch (sig.kind) {
      case "meteor": {
        // A burning rock falls out of the dark at a slant, trailing fire and smoke, and craters the floor.
        // It enters at the top of the view, so the whole fall is seen.
        const sky = add(ground, [-2.6 - p * 0.15, 5.2 + p * 0.2, -3.2]);
        const r = 0.28 * k;
        const meteors = p >= 3 ? [0, 1, 2] : [0];
        meteors.forEach((m) => {
          const delay = m * 0.12, off: Vec3 = m === 0 ? [0, 0, 0] : [(m === 1 ? -1 : 1) * (0.9 + p * 0.1), 0, m === 1 ? 0.5 : -0.4];
          const target = add(ground, off), start = add(sky, scale(off, 2)), f = clamp01((t + fx.lead - delay) / (fx.lead - delay));
          if (f <= 0 || f >= 1) return;
          const pos = lerp3(start, target, Math.pow(f, 1.6)), rad = m === 0 ? r : r * 0.45;
          this.rock(pos, rad, t * 8 + m, fx.seed + m, hot, 1);
          if (m === 0) this.particles.lights.push({ p: pos, color: pal.mid, intensity: 1.2 + p * 0.15, age: 0, life: 0.0001 });
          const trail = normalize(sub(start, target));
          this.ribbon([pos, add(pos, scale(trail, 1.6 * k)), add(pos, scale(trail, 3.4 * k))], normalize(cross(trail, sub(eye, pos))), (i) => rad * (1.2 - i * 0.4), (i) => (i === 0 ? hot : i === 1 ? pal.mid : pal.edge), (i) => [0.55, 0.3, 0][i]);
          for (let j = 0; j < 2 + p; j++) this.particles.spawn(add(pos, scale(trail, Math.random() * rad * 2)), scale(normalize([Math.random() - 0.5, Math.random(), Math.random() - 0.5]), 0.6), 0.5, rad * (0.8 + Math.random()), Math.random() > 0.5 ? pal.mid : pal.edge, { drag: 2, grow: -rad });
          if (Math.random() < 0.6) this.smokePuff(add(pos, scale(trail, rad * 3)), rad * 3, 0.35);
        });
        land(3 + p, 1.06 + p * 0.008);
        this.once(fx, "boom", impact, () => {
          this.burst(add(ground, [0, 0.4, 0]), 30 + p * 14, 4.5 * k, 0.8, 0.2 * k, [hot, pal.mid, pal.edge, pal.dark], -4, fx.seed);
          this.chunksBurst(fx, add(ground, [0, 0.2, 0]), 6 + p * 3, 2.6, 0.08 * k, [0.3, 0.24, 0.2]);
          this.chunksBurst(fx, add(ground, [0, 0.3, 0]), 2 + p, 2.2, 0.06 * k, hot, true);
          this.flash(add(ground, [0, 1, 0]), pal.mid, 3.5 + p * 0.8, 0.7);
        });
        if (impact) {
          const e = smooth(after / 0.7), fade = 1 - smooth((after - 0.2) / 1.4);
          // A fireball that swells and rolls up into smoke, a shockwave across the floor, and a glowing crater.
          this.ring(add(ground, [0, 0.05, 0]), UP, 0.4 + e * (2.4 + p * 0.5) * big, 0.25 + e * 0.3, pal.mid, 0.9 * (1 - e));
          if (p >= 3) this.ring(add(ground, [0, 0.06, 0]), UP, 0.3 + smooth(after / 1.0) * (3.4 + p * 0.5) * big, 0.15, pal.core, 0.6 * (1 - smooth(after / 1.0)));
          if (after < 0.5) this.dome(ground, (0.5 + e * 1.1) * k, pal.mid, 0.55 * (1 - after / 0.5), eye, after * 10);
          if (after < 1.3 && Math.random() < 0.8) this.smokePuff(add(ground, [(Math.random() - 0.5) * 1.5, 0.6 + after * 2.2, (Math.random() - 0.5) * 1.5]), (0.7 + after) * k, 0.45 * (1 - after / 1.3));
          this.decals.push({ p: [ground[0], 0.03, ground[2]], size: (1.4 + p * 0.25) * big, color: [0, 0, 0], alpha: 0.75 * fade });
          this.rings.push({ p: [ground[0], 0.04, ground[2]], size: (1.1 + p * 0.2) * big, color: pal.edge, alpha: 0.9 * fade });
          if (p >= 5 && after < 1.6) {
            // Rank V: a pillar of flame rises from the crater and the ground keeps burning.
            this.beam(ground, (3 + after * 3) * (1 - smooth((after - 0.6) / 1.0)), 0.5 * k, pal.mid, 0.8 * (1 - after / 1.6), eye);
            for (let j = 0; j < 2; j++) this.particles.spawn(add(ground, [(Math.random() - 0.5) * 2, 0.1, (Math.random() - 0.5) * 2]), [0, 1.4 + Math.random(), 0], 0.6, 0.18, Math.random() > 0.5 ? pal.core : pal.mid, { drag: 1, grow: -0.2 });
          }
        }
        break;
      }
      case "fireball": case "arcane": {
        // An orb flies from the caster's hand, spiralling with light, and bursts on the target.
        const f = pre, pos = lerp3(from, to, smooth(f));
        if (!impact) {
          const r = (sig.kind === "fireball" ? 0.16 : 0.12) * k;
          this.pointed(pos, dir, t * 9, [r * 1.6, r * 1.6, r * 1.6], hot, true);
          this.particles.lights.push({ p: pos, color: pal.mid, intensity: 1.5 + p * 0.4, age: 0, life: 0.0001 });
          for (let j = 0; j < 2 + p; j++) this.particles.spawn(pos, scale(normalize([Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5]), 0.5), 0.35, r * 1.4, j % 2 ? pal.mid : pal.edge, { drag: 1, grow: -r });
          // Spirals of light wind around the flight path (two strands, three at rank III and up).
          const strands = p >= 3 ? 3 : 2;
          for (let sIdx = 0; sIdx < strands; sIdx++) {
            const pts: Vec3[] = [];
            for (let i = 0; i <= 8; i++) {
              const g = Math.max(0, smooth(f) - i * 0.03), base = lerp3(from, to, g), ang = g * 26 + sIdx * ((Math.PI * 2) / strands);
              const side = normalize(cross(dir, UP)), upv = cross(side, dir);
              pts.push(add(base, add(scale(side, Math.cos(ang) * r * 1.8), scale(upv, Math.sin(ang) * r * 1.8))));
            }
            this.ribbon(pts, axes.up, (i) => r * 0.35 * (1 - i / 8), () => pal.mid, (i) => 0.9 * (1 - i / 8));
          }
        }
        land(sig.kind === "fireball" ? 1.5 + p * 0.3 : 1 + p * 0.25, 1.03 + p * 0.006);
        this.once(fx, "boom", impact, () => {
          this.burst(to, 28 + p * 12, 4 * k, 0.55, 0.2 * k, [hot, pal.mid, pal.edge], sig.kind === "fireball" ? -2 : 0, fx.seed);
          this.flash(to, pal.mid, 3 + p, 0.4);
        });
        if (impact && after < 0.6) {
          const e = smooth(after / 0.45);
          this.dome(sub(to, [0, 0.4 * k, 0]), (0.35 + e * 0.9) * k, pal.mid, 1.2 * (1 - after / 0.6), eye, after * 12);
          if (sig.kind === "arcane") this.ring(to, normalize(sub(eye, to)), (0.3 + e * 1.0) * k, 0.06 * k, pal.core, 1 - after / 0.6);
          if (sig.kind === "fireball" && Math.random() < 0.7) this.smokePuff(add(to, [0, after * 1.5, 0]), (0.5 + after) * k, 0.35 * (1 - after / 0.6));
        }
        if (impact && p >= 5 && after < 0.9) this.ring(to, normalize(sub(eye, to)), (0.5 + smooth(after / 0.9) * 2.2) * k, 0.05, hot, 1 - after / 0.9);
        break;
      }
      case "lightning": {
        // Lightning leaps from the sky (or the previous target) to each foe, with forks at higher ranks.
        const src = fx.chainFrom ?? add(to, [0.6, 6, -1]);
        land(1 + p * 0.3, 1.03);
        this.once(fx, "boom", impact, () => { this.burst(to, 20 + p * 8, 4, 0.35, 0.12, [hot, pal.mid, pal.edge], 0, fx.seed); this.flash(to, pal.edge, 4 + p, 0.25); });
        if (impact && after < 0.35 + p * 0.03) {
          const flick = Math.floor(after * 30);
          const a = 1 - after / (0.35 + p * 0.03);
          this.bolt(src, to, fx.seed * 13 + flick, 0.05 + p * 0.012, pal.edge, a, eye);
          for (let b = 0; b < Math.max(0, p - 1); b++) {
            const r = rand(fx.seed * 7 + b + flick), mid = lerp3(src, to, 0.4 + r() * 0.4);
            this.bolt(mid, add(mid, [(r() - 0.5) * 2, -0.8 - r(), (r() - 0.5) * 1.5]), fx.seed + b * 3 + flick, 0.025, pal.edge, a * 0.7, eye);
          }
          this.ring(add(ground, [0, 0.05, 0]), UP, 0.4 + after * 3, 0.08, pal.edge, a);
        }
        break;
      }
      case "frost": {
        // Ice spikes burst out of the floor around the target; deep freeze (and rank V) encases it.
        const n = 3 + p * 2 + (sig.big ? 3 : 0);
        land(1 + p * 0.3, 1.035);
        this.once(fx, "boom", impact, () => { this.burst(to, 24 + p * 8, 3, 0.6, 0.12, [hot, pal.mid, pal.edge], -2, fx.seed); this.flash(to, pal.mid, 3 + p, 0.5); });
        if (!impact) this.ring(add(ground, [0, 0.05, 0]), UP, 1.2 * k * (1 - pre * 0.6), 0.05, pal.mid, pre);
        if (impact) {
          const grow = smooth(after / 0.18), melt = 1 - smooth((after - 1.2) / 0.6), r = rand(fx.seed);
          for (let i = 0; i < n; i++) {
            const a = (i / n) * Math.PI * 2 + r(), dist = (0.35 + r() * 0.5) * k, h = (0.5 + r() * 0.9) * k * grow * melt;
            const base = add(ground, [Math.cos(a) * dist, 0, Math.sin(a) * dist]), tilt = normalize([Math.cos(a) * 0.5, 1, Math.sin(a) * 0.5]);
            this.pointed(add(base, scale(tilt, h / 2)), tilt, a, [0.12 * k, 0.12 * k, h], mixRgb(pal.mid, [1, 1, 1], 0.3), i % 3 === 0);
          }
          if ((sig.big || p >= 5) && melt > 0) this.pointed(add(ground, [0, 0.9 * k * grow, 0]), UP, 0.4, [0.9 * k, 1.8 * k * grow, 0.6 * k], mixRgb(pal.edge, [1, 1, 1], 0.4), false);
          if (Math.random() < 0.5) this.smokePuff(add(ground, [(Math.random() - 0.5) * 1.5, 0.2, (Math.random() - 0.5) * 1.5]), 0.6 * k, 0.25 * melt, mixRgb(pal.mid, [1, 1, 1], 0.5));
          this.rings.push({ p: [ground[0], 0.04, ground[2]], size: 1.3 * k, color: pal.edge, alpha: 0.6 * melt });
        }
        break;
      }
      case "flame": case "poison": {
        // Fire (or poison) catches and climbs the target, then keeps burning a while.
        land(0.8 + p * 0.2, 1.025);
        if (impact) {
          const life = 1 - smooth((after - 0.9) / 0.7), r = 0.4 * k;
          for (let j = 0; j < 2 + p; j++) {
            const base = add(ground, [(Math.random() - 0.5) * r * 2, Math.random() * 1.2 * k, (Math.random() - 0.5) * r]);
            this.particles.spawn(base, [(Math.random() - 0.5) * 0.3, 1 + Math.random() * 1.2, 0], 0.5, (0.12 + Math.random() * 0.1) * k * life, Math.random() > 0.4 ? pal.mid : pal.core, { drag: 1, grow: -0.2 });
          }
          if (sig.kind === "poison" || Math.random() < 0.3) this.smokePuff(add(ground, [(Math.random() - 0.5), 0.8 + after, 0]), 0.6 * k, 0.3 * life, sig.kind === "poison" ? mixRgb(pal.dark, pal.edge, 0.4) : [0.12, 0.1, 0.1]);
          this.particles.lights.push({ p: add(ground, [0, 0.8, 0]), color: pal.mid, intensity: (1.5 + p * 0.4) * life * (0.8 + Math.random() * 0.4), age: 0, life: 0.0001 });
          this.rings.push({ p: [ground[0], 0.04, ground[2]], size: 0.9 * k, color: pal.edge, alpha: 0.5 * life });
        }
        break;
      }
      case "holy": {
        // A column of light falls on the target, with a sigil on the floor; wider and brighter by rank.
        if (!impact) this.ring(add(ground, [0, 0.05, 0]), UP, 0.9 * k, 0.04, pal.mid, pre);
        land(1 + p * 0.3, 1.035);
        this.once(fx, "boom", impact, () => { this.burst(to, 26 + p * 10, 3.5, 0.7, 0.14, [hot, pal.mid], -1, fx.seed); this.flash(add(to, [0, 1, 0]), pal.mid, 4 + p * 1.2, 0.6); });
        if (impact && after < 1.0) {
          const a = 1 - smooth((after - 0.2) / 0.8), w = (0.25 + p * 0.07) * big * (1 + smooth(after / 0.15) * 0.4);
          this.beam(ground, 8, w * 1.8, pal.mid, 0.28 * a, eye);
          this.beam(ground, 8, w * 0.6, hot, 0.7 * a, eye);
          this.ring(add(ground, [0, 0.05, 0]), UP, 0.9 * k + after * 0.6, 0.06, pal.core, a);
          if (p >= 3) this.ring(add(ground, [0, 0.06, 0]), UP, 0.5 * k, 0.04, pal.edge, a);
          for (let j = 0; j < p; j++) this.particles.spawn(add(ground, [(Math.random() - 0.5) * w * 3, Math.random() * 3, (Math.random() - 0.5) * w * 2]), [0, 1.5, 0], 0.6, 0.06, hot, { drag: 0.5 });
        }
        break;
      }
      case "arrow": {
        // A real arrow in flight, on a shallow arc, with a streak behind it; glowing and doubled at higher ranks.
        const arcPos = (f: number) => add(lerp3(from, to, f), [0, Math.sin(f * Math.PI) * 0.4, 0]);
        const glowing = p >= 3 || sig.palette !== "physical";
        const ghosts = p >= 5 ? 3 : 1;
        if (!impact) for (let g = 0; g < ghosts; g++) {
          const f = clamp01(pre - g * 0.08);
          if (f <= 0) continue;
          const pos = arcPos(f), d = normalize(sub(arcPos(Math.min(1, f + 0.02)), pos));
          this.arrowAt(pos, d, (0.7 + p * 0.05) * (sig.big ? 1.3 : 1) * (g ? 0.8 : 1), [0.42, 0.3, 0.18], glowing, pal.mid);
          this.ribbon([pos, arcPos(Math.max(0, f - 0.1)), arcPos(Math.max(0, f - 0.25))], axes.up, (i) => [0.04, 0.03, 0][i] * (1 + p * 0.2), () => pal.mid, (i) => [0.9, 0.5, 0][i]);
        }
        land(0.7 + p * 0.2, 1.025 + p * 0.004);
        this.once(fx, "boom", impact, () => { this.burst(to, 14 + p * 8, 3, 0.4, 0.1, [hot, pal.mid], -2, fx.seed); this.flash(to, pal.mid, 1.5 + p * 0.6, 0.25); });
        if (impact && after < 0.8) this.arrowAt(add(to, scale(dir, -0.25)), dir, 0.7 + p * 0.05, [0.42, 0.3, 0.18], glowing, pal.mid);
        if (impact && p >= 3 && after < 0.4) this.ring(to, normalize(sub(eye, to)), 0.2 + after * 1.5, 0.04, pal.mid, 1 - after / 0.4);
        break;
      }
      case "volley": {
        // Arrows rain down out of the dark across the target, and stick in the floor.
        const n = 5 + p * 2 + (sig.big ? 4 : 0), r = rand(fx.seed);
        const spots = Array.from({ length: n }, () => [ (r() - 0.5) * 1.6 * k, (r() - 0.5) * 1.0 * k, r() * 0.25 ] as [number, number, number]);
        spots.forEach(([dx, dz, delay], i) => {
          const hitAt = delay - 0.1, f = clamp01((t - hitAt + fx.lead) / fx.lead);
          const tgt = add(ground, [dx, 0, dz]), src = add(tgt, [-2.5, 7, 2.5]);
          if (t < hitAt) {
            if (f > 0) { const pos = lerp3(src, tgt, f); this.arrowAt(pos, normalize(sub(tgt, src)), 0.6, [0.42, 0.3, 0.18], p >= 3, pal.mid); }
          } else if (t < hitAt + 1.3) {
            this.arrowAt(add(tgt, scale(normalize(sub(src, tgt)), 0.25)), normalize(sub(tgt, src)), 0.6, [0.42, 0.3, 0.18], p >= 3, pal.mid);
            this.once(fx, "hit" + i, true, () => this.burst(add(tgt, [0, 0.05, 0]), 4 + p, 1.5, 0.3, 0.06, [pal.mid, pal.edge], -3, i));
          }
        });
        land(1 + p * 0.3, 1.03);
        break;
      }
      case "slash": case "twin": case "cleave": case "claws": {
        // Blades leave ribbons of light across the target: one arc, two crossing, a wide sweep, or three claw rakes.
        const lines = sig.kind === "twin" ? 2 : sig.kind === "claws" ? (p >= 4 ? 4 : 3) : 1;
        const wide = sig.kind === "cleave" ? 1.8 : 1;
        land(0.8 + p * 0.3, 1.03 + p * 0.005);
        this.once(fx, "boom", impact, () => { this.burst(to, 16 + p * 8, 3.5, 0.4, 0.1, [hot, pal.mid, pal.edge], -2, fx.seed); this.flash(to, pal.mid, 2 + p * 0.7, 0.3); });
        if (t > -0.12 && t < 0.6) {
          const sweep = smooth((t + 0.12) / 0.2), fade = 1 - smooth((t - 0.08) / 0.52);
          for (let l = 0; l < lines; l++) {
            const tilt = sig.kind === "twin" ? (l ? 0.7 : -0.7) : sig.kind === "claws" ? -0.9 : sig.kind === "cleave" ? 0.15 : -0.55;
            const off = sig.kind === "claws" ? (l - (lines - 1) / 2) * 0.22 * k : 0;
            const pts: Vec3[] = [];
            for (let i = 0; i <= 12; i++) {
              const a = (-0.9 + (i / 12) * 1.8 * sweep) * wide;
              const across = add(scale(axes.right, Math.sin(a) * 0.9 * k + off), scale(axes.up, (Math.cos(a) - 0.6) * 0.4 * k * Math.sign(tilt) + Math.sin(a) * tilt * 0.6 * k));
              pts.push(add(add(to, across), scale(axes.forward, -0.4)));
            }
            const width = (0.1 + p * 0.03) * k;
            this.ribbon(pts, axes.up, (i) => width * Math.sin((i / 12) * Math.PI), (i) => mixRgb(pal.edge, hot, i / 12), (i) => fade * (0.4 + 0.6 * i / 12) * 1.3);
            if (p >= 3) this.ribbon(pts.map((q) => add(q, scale(axes.up, -0.05))), axes.up, (i) => width * 2.4 * Math.sin((i / 12) * Math.PI), () => pal.edge, () => fade * 0.35);
          }
          if (p >= 5 && t > 0) this.ring(to, normalize(sub(eye, to)), 0.3 + t * 3, 0.05, hot, fade);
        }
        if (sig.kind === "claws" && impact && after < 0.5) this.ring(add(ground, [0, 0.05, 0]), UP, 0.5 + after * 2, 0.08, pal.mid, 1 - after / 0.5);
        break;
      }
      case "thrust": {
        // A piercing streak straight through the target, with an afterimage; rank V punches out the back.
        land(0.8 + p * 0.3, 1.04 + (sig.big ? 0.02 : 0));
        this.once(fx, "boom", impact, () => { this.burst(to, 14 + p * 8, 4, 0.35, 0.09, [hot, pal.mid], 0, fx.seed); this.flash(to, pal.mid, 2 + p, 0.25); });
        if (t > -0.08 && t < 0.4) {
          const fade = 1 - smooth((t - 0.02) / 0.38), through = (0.5 + (p >= 5 || sig.big ? 2.5 : 0.3)) * k;
          const a = add(to, scale(axes.forward, -0.4)), start = add(a, add(scale(axes.right, -1.5 * k), scale(axes.up, -0.3 * k))), end = add(to, scale(normalize(sub(to, start)), through));
          this.ribbon([start, a, end], axes.up, (i) => [0.01, 0.06 + p * 0.015, 0.01][i] * k, (i) => [pal.edge, hot, pal.mid][i], (i) => [0, 1.3, 0.6][i] * fade);
          this.ring(to, normalize(sub(eye, to)), 0.15 + smooth(Math.max(0, t) / 0.3) * (0.5 + p * 0.1), 0.04, pal.mid, fade);
        }
        break;
      }
      case "smash": case "bash": case "quake": case "stampede": {
        // A heavy blow comes down: a falling arc, a shockwave along the floor, rubble; bashes add circling stars.
        const quake = sig.kind === "quake" || sig.kind === "stampede";
        if (!quake && t > -0.15 && t < 0.15) {
          const sweep = smooth((t + 0.15) / 0.15), pts: Vec3[] = [];
          for (let i = 0; i <= 10; i++) { const a = -1.2 + (i / 10) * 1.6 * sweep; pts.push(add(add(to, [0, 0.4 * k, 0]), add(scale(axes.up, Math.cos(a) * 1.2 * k - 0.8 * k), scale(axes.right, Math.sin(a) * 0.4 * k)))); }
          this.ribbon(pts, axes.right, (i) => (0.08 + p * 0.025) * k * Math.sin((i / 10) * Math.PI), () => hot, (i) => i / 10);
        }
        land((sig.kind === "bash" ? 1.4 : 2) + p * 0.45, 1.04 + p * 0.006);
        this.once(fx, "boom", impact, () => {
          this.burst(add(ground, [0, 0.3, 0]), 20 + p * 10, 4, 0.5, 0.12, [hot, pal.mid, pal.edge], -6, fx.seed);
          this.chunksBurst(fx, add(ground, [0, 0.1, 0]), (quake ? 8 : 3) + p * 2, 3 * k, 0.1 * k, [0.32, 0.28, 0.25]);
          this.flash(add(ground, [0, 0.6, 0]), pal.mid, 2.5 + p, 0.35);
        });
        if (impact && after < 1.0) {
          const e = smooth(after / 0.6), a = 1 - after / 1.0;
          const reach = (quake ? 3.5 : 1.4 + p * 0.25) * big;
          this.ring(add(ground, [0, 0.05, 0]), UP, 0.3 + e * reach, 0.12 + p * 0.03, pal.mid, a);
          if (p >= 3) this.ring(add(ground, [0, 0.06, 0]), UP, 0.2 + smooth(after / 0.9) * reach * 1.3, 0.06, pal.edge, a * 0.7);
          if (Math.random() < 0.6) this.smokePuff(add(ground, [(Math.random() - 0.5) * reach, 0.2, (Math.random() - 0.5) * reach * 0.6]), 0.5 + after, 0.3 * a, [0.3, 0.27, 0.24]);
          this.decals.push({ p: [ground[0], 0.03, ground[2]], size: (0.9 + p * 0.2) * big, color: [0, 0, 0], alpha: 0.5 * a });
          if (quake && after < 0.6) {
            const r = rand(fx.seed + 5);
            for (let i = 0; i < 5 + p * 2; i++) {
              const ang = r() * Math.PI * 2, dist = r() * reach * e, h = 0.5 * k * (1 - smooth((after - 0.25) / 0.35));
              this.pointed(add(ground, [Math.cos(ang) * dist, h / 2, Math.sin(ang) * dist * 0.6]), [Math.cos(ang) * 0.3, 1, Math.sin(ang) * 0.3], ang, [0.2, 0.2, Math.max(0.01, h)], [0.35, 0.3, 0.27], false);
            }
          }
        }
        if (sig.kind === "bash" && impact && after < 1.2) {
          // Stunned: stars circle the target's head.
          for (let i = 0; i < 3 + Math.floor(p / 2); i++) {
            const a = after * 6 + (i / 3) * Math.PI * 2, star = add(add(to, [0, 0.55 * k, 0]), [Math.cos(a) * 0.35 * k, 0, Math.sin(a) * 0.2 * k]);
            this.particles.spawn(star, [0, 0, 0], 0.08, 0.09, hot, { drag: 0 });
          }
        }
        break;
      }
      case "knives": {
        // A fan of spinning blades flies at the target from the actor.
        const n = 4 + p * 2 + (sig.big ? 4 : 0), r = rand(fx.seed);
        for (let i = 0; i < n; i++) {
          const spread: Vec3 = [(r() - 0.5) * 1.6, (r() - 0.3) * 0.8, 0], delay = r() * 0.1, f = clamp01(pre - delay);
          if (impact || f <= 0) continue;
          const mid = add(lerp3(from, to, 0.5), spread), pos = f < 0.5 ? lerp3(from, mid, f * 2) : lerp3(mid, add(to, scale(spread, 0.15)), (f - 0.5) * 2);
          this.pointed(pos, dir, t * 30 + i, [0.05, 0.01, 0.28], p >= 3 ? pal.mid : [0.8, 0.82, 0.88], p >= 3);
          this.ribbon([pos, sub(pos, scale(dir, 0.4))], axes.up, () => 0.02, () => pal.mid, (j) => (j ? 0 : 0.7));
        }
        land(0.8 + p * 0.3, 1.03);
        this.once(fx, "boom", impact, () => { this.burst(to, 18 + p * 8, 4, 0.35, 0.08, [hot, pal.mid, pal.edge], -2, fx.seed); this.flash(to, pal.mid, 2 + p * 0.5, 0.25); });
        if (impact && sig.big && after < 0.6) this.ring(to, normalize(sub(eye, to)), 0.3 + after * 2.5, 0.06, pal.mid, 1 - after / 0.6);
        break;
      }
      case "shout": {
        // Rings of sound roll out from the actor across the room.
        const a = clamp01(1 - after / 1.0);
        for (let w = 0; w < 2 + Math.floor(p / 2); w++) {
          const f = after - w * 0.15;
          if (f < 0 || f > 0.9) continue;
          const center = fx.firstPerson ? add(eye, scale(axes.forward, 1.2)) : add(from, [0, 0.2, 0]);
          this.ring(center, fx.firstPerson ? axes.forward : normalize(sub(to, from)), 0.3 + f * (4 + p), 0.05 + 0.04 * (1 - f), pal.mid, a * (1 - f / 0.9));
        }
        this.once(fx, "land", impact, () => { this.host.shake(1 + p * 0.4); this.host.beat(to, 1.03, 400); });
        break;
      }
      case "shield": case "dome": {
        // A shimmering shield: a dome over the body (or the party) in the cast view, a sheet of hexes before the eye in
        // first person; brighter and lasting longer by rank.
        const life = (AFTER[sig.kind] ?? 1.4) + (p >= 5 ? 0.5 : 0), rise = smooth(after / 0.2), fall = 1 - smooth((after - life + 0.5) / 0.5);
        const a = rise * fall * (0.55 + p * 0.1);
        if (fx.firstPerson) {
          const c = add(eye, scale(axes.forward, 1.3));
          this.dome(add(c, scale(axes.up, -1.1)), 1.6 * (sig.kind === "dome" ? 1.3 : 1), pal.mid, a * 0.6, eye, after * 4);
          this.ring(c, axes.forward, 0.4 + rise * 0.9, 0.04, pal.core, a * (1 - smooth(after / 0.6)));
        } else {
          const radius = (sig.kind === "dome" ? 2.6 : 0.8) * (1 + p * 0.06) * big;
          this.dome(ground, radius, pal.mid, a, eye, after * 4);
          this.rings.push({ p: [ground[0], 0.04, ground[2]], size: radius * 1.1, color: pal.edge, alpha: a });
        }
        this.once(fx, "land", impact, () => { this.flash(fx.firstPerson ? add(eye, scale(axes.forward, 1.2)) : add(ground, [0, 1, 0]), pal.mid, 2 + p * 0.5, 0.5); this.host.shake(0.6 + p * 0.2); });
        if (impact && Math.random() < 0.3 + p * 0.1) {
          const c = fx.firstPerson ? add(eye, add(scale(axes.forward, 1.3), add(scale(axes.right, (Math.random() - 0.5) * 2), scale(axes.up, (Math.random() - 0.5) * 1.2)))) : add(ground, [(Math.random() - 0.5) * 2, Math.random() * 2, (Math.random() - 0.5) * 2]);
          this.particles.spawn(c, [0, 0.3, 0], 0.5, 0.05, pal.core, { drag: 1 });
        }
        break;
      }
      case "heal": case "empower": case "timewarp": case "resurrect": {
        // Light gathers on the target: motes rise and a halo turns (a clock face for time warp); resurrection drops a
        // pillar of light.
        const life = AFTER[sig.kind] ?? 1.5, a = smooth(after / 0.2) * (1 - smooth((after - life + 0.5) / 0.5));
        const c = fx.firstPerson ? add(eye, add(scale(axes.forward, 1.4), scale(axes.up, -0.7))) : ground;
        const spread = fx.firstPerson ? 1.6 : sig.scope === "party" ? 2.6 : 0.8;
        for (let j = 0; j < 1 + p; j++) this.particles.spawn(add(c, [(Math.random() - 0.5) * spread, Math.random() * 0.3, (Math.random() - 0.5) * spread * 0.6]), [0, 0.8 + Math.random() * 1.2, 0], 1, 0.06 + p * 0.01, Math.random() > 0.5 ? pal.core : pal.mid, { drag: 0.6 });
        const n = fx.firstPerson ? axes.forward : UP;
        const centre = fx.firstPerson ? add(eye, scale(axes.forward, 1.4)) : add(c, [0, 0.06, 0]);
        if (sig.kind === "timewarp") {
          this.ring(centre, n, spread * 0.6, 0.04, pal.mid, a);
          for (let i = 0; i < 12; i++) {
            const ang = (i / 12) * Math.PI * 2 - after * (i % 3 === 0 ? -2 : 3);
            const u = normalize(Math.abs(n[1]) > 0.9 ? cross(n, [1, 0, 0]) : cross(n, UP)), v = cross(n, u);
            const q = add(centre, add(scale(u, Math.cos(ang) * spread * 0.6), scale(v, Math.sin(ang) * spread * 0.6)));
            this.particles.spawn(q, [0, 0, 0], 0.06, i % 3 === 0 ? 0.08 : 0.04, pal.core, { drag: 0 });
          }
        } else this.ring(centre, n, spread * 0.5 + Math.sin(after * 3) * 0.05, 0.04 + p * 0.008, pal.mid, a * 0.8);
        if (sig.kind === "empower" && !fx.firstPerson) for (let r = 0; r < 2; r++) this.ring(add(c, [0, 0.3 + ((after * 1.2 + r * 0.5) % 1.6), 0]), UP, spread * 0.4, 0.03, pal.core, a * 0.6);
        if (sig.kind === "resurrect" && !fx.firstPerson) { this.beam(ground, 9, 0.5 * big, pal.mid, 0.6 * a, eye); this.beam(ground, 9, 0.18, pal.core, 1.2 * a, eye); }
        this.particles.lights.push({ p: add(c, [0, 1, 0]), color: pal.mid, intensity: (1.2 + p * 0.4) * a, age: 0, life: 0.0001 });
        break;
      }
      case "mark": case "sigil": {
        // A turning rune circle under the target; marks also hang a reticle over it.
        const life = AFTER[sig.kind] ?? 2, a = smooth(after / 0.2) * (1 - smooth((after - life + 0.4) / 0.4));
        const radius = (0.8 + p * 0.08) * k;
        this.ring(add(ground, [0, 0.06, 0]), UP, radius, 0.04, pal.mid, a);
        this.ring(add(ground, [0, 0.06, 0]), UP, radius * 0.7, 0.025, pal.core, a * 0.8);
        for (let i = 0; i < 6 + p; i++) {
          const ang = (i / (6 + p)) * Math.PI * 2 + after * (sig.kind === "sigil" ? 1.2 : -0.8);
          this.particles.spawn(add(ground, [Math.cos(ang) * radius * 0.85, 0.08, Math.sin(ang) * radius * 0.85]), [0, 0.05, 0], 0.06, 0.06, pal.core, { drag: 0 });
        }
        if (sig.kind === "mark") {
          const over = add(to, [0, 0.7 * k, 0]), n = normalize(sub(eye, over));
          this.ring(over, n, 0.22 * k * (1 + 0.1 * Math.sin(after * 8)), 0.025, pal.mid, a);
          const u = normalize(cross(n, UP)), v = cross(n, u);
          for (const d of [u, v]) this.ribbon([add(over, scale(d, -0.36 * k)), add(over, scale(d, -0.16 * k))], cross(n, d), () => 0.015, () => pal.mid, () => a);
          for (const d of [u, v]) this.ribbon([add(over, scale(d, 0.16 * k)), add(over, scale(d, 0.36 * k))], cross(n, d), () => 0.015, () => pal.mid, () => a);
        } else if (after < 0.5) for (let j = 0; j < p; j++) this.particles.spawn(add(ground, [(Math.random() - 0.5) * radius, 0.1, (Math.random() - 0.5) * radius]), [0, 1.2, 0], 0.5, 0.05, pal.mid, { drag: 0.5 });
        this.once(fx, "land", impact, () => { this.flash(add(ground, [0, 0.5, 0]), pal.mid, 1.5 + p * 0.4, 0.4); this.host.beat(to, 1.025, 350); });
        break;
      }
      case "smoke": {
        // A puff of smoke swallows the actor.
        const a = 1 - smooth(after / 1.3);
        const c = fx.firstPerson ? add(eye, scale(axes.forward, 1.2)) : add(ground, [0, 0.5, 0]);
        for (let j = 0; j < 2 + Math.floor(p / 2); j++) if (after < 0.6) this.smokePuff(add(c, [(Math.random() - 0.5) * 1.6, (Math.random() - 0.5) * 0.8, (Math.random() - 0.5) * 1.2]), 0.5 + after * 1.5 + Math.random() * 0.4, 0.5 * a, mixRgb([0.08, 0.07, 0.09], pal.dark, 0.5));
        if (p >= 3 && after < 0.6) this.particles.spawn(add(c, [(Math.random() - 0.5), Math.random(), 0]), [0, 0.5, 0], 0.5, 0.04, pal.core, { drag: 1 });
        break;
      }
    }
  }
}

/** Floats per glow vertex: position, rgba, edge. */
export const GLOW_FLOATS = 8;
export { MESH_FLOATS };
