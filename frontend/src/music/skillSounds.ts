// Skill sounds (ADR 0046): every skill signature has a cast and an impact sound, built from the same synth steps
// as the other effects, and each grows with the skill's rank - a heavier body at II and IV, a shimmer or second
// layer at III, and a long, deep tail at V - so ranking a skill up is something you hear as well as see.
import type { FilterKind, NoiseStep, Step, ToneStep, Wave } from "./types.ts";
import type { SoundKind } from "../world3d/signatures.ts";

const tone = (f: number, d: number, w: Wave, v: number, o: Partial<ToneStep> = {}): ToneStep => ({ k: "tone", f, d, w, v, ...o });
const noise = (d: number, f: number, v: number, ft: FilterKind = "lowpass", o: Partial<NoiseStep> = {}): NoiseStep => ({ k: "noise", d, f, v, ft, ...o });

const CAST: Partial<Record<SoundKind, Step[]>> = {
  boom: [noise(1.0, 300, 0.14, "lowpass", { to: 1600, a: 0.6 }), tone(70, 1.0, "sawtooth", 0.06, { to: 140, a: 0.7 })],
  fire: [noise(0.35, 900, 0.16, "bandpass", { q: 1.2, to: 2600, a: 0.08 }), tone(180, 0.3, "triangle", 0.06, { to: 320 })],
  arcane: [tone(440, 0.3, "sine", 0.08, { to: 880, a: 0.05 }), tone(660, 0.3, "triangle", 0.04, { to: 1320, a: 0.05 })],
  bow: [{ k: "metal", d: 0.12, v: 0.05, f: 1800, base: 90 }, noise(0.18, 2800, 0.12, "bandpass", { q: 2, to: 900, at: 0.02 })],
  blade: [noise(0.14, 3000, 0.14, "bandpass", { q: 1.5, to: 6000 })],
  pierce: [noise(0.1, 4200, 0.12, "highpass", { to: 8000 })],
  heavy: [noise(0.2, 400, 0.12, "lowpass", { to: 1200, a: 0.12 })],
  holy: [tone(784, 0.35, "sine", 0.06, { a: 0.1 }), tone(1175, 0.35, "sine", 0.04, { a: 0.12 })],
  ice: [tone(1760, 0.2, "sine", 0.04, { to: 2637 }), noise(0.2, 6000, 0.06, "highpass")],
};

const IMPACT: Record<SoundKind, Step[]> = {
  boom: [noise(0.5, 1800, 0.36, "lowpass", { to: 200 }), tone(60, 1.1, "sine", 0.55, { to: 28, a: 0.003 }), tone(110, 0.5, "sawtooth", 0.14, { to: 40, a: 0.002 }), { k: "crunch", d: 0.2, v: 0.3 }, noise(1.2, 500, 0.16, "lowpass", { at: 0.1, a: 0.05 })],
  fire: [noise(0.4, 2200, 0.26, "lowpass", { to: 400 }), tone(90, 0.45, "sine", 0.34, { to: 40, a: 0.003 }), noise(0.6, 1400, 0.08, "bandpass", { q: 0.8, at: 0.08, a: 0.05 })],
  arcane: [tone(330, 0.4, "sine", 0.18, { to: 990, a: 0.002 }), tone(165, 0.5, "triangle", 0.12, { to: 82 }), noise(0.25, 3000, 0.08, "bandpass", { q: 2, to: 800 })],
  zap: [noise(0.08, 5000, 0.28, "highpass"), tone(2400, 0.1, "square", 0.06, { to: 300, a: 0.001 }), noise(0.3, 1800, 0.12, "bandpass", { q: 3, at: 0.04, to: 600 }), tone(80, 0.3, "sine", 0.2, { to: 50 })],
  ice: [tone(2637, 0.4, "sine", 0.07, { a: 0.001 }), noise(0.15, 7000, 0.2, "highpass"), tone(1318, 0.5, "sine", 0.05, { at: 0.05, a: 0.001 }), { k: "metal", d: 0.4, v: 0.04, f: 4200, base: 71 }],
  holy: [tone(523, 0.8, "sine", 0.12, { a: 0.01 }), tone(784, 0.8, "sine", 0.09, { a: 0.02 }), tone(1047, 0.8, "sine", 0.06, { a: 0.03 }), noise(0.4, 5000, 0.06, "highpass", { a: 0.05 }), tone(130, 0.5, "sine", 0.2, { to: 90 })],
  bow: [{ k: "crunch", d: 0.06, v: 0.22 }, tone(240, 0.12, "triangle", 0.18, { to: 120, a: 0.001 }), noise(0.05, 2400, 0.14)],
  blade: [{ k: "crunch", d: 0.09, v: 0.34 }, { k: "metal", d: 0.25, v: 0.05, f: 3200, base: 64 }, tone(140, 0.18, "triangle", 0.22, { to: 60, a: 0.002 })],
  pierce: [{ k: "crunch", d: 0.06, v: 0.3 }, tone(900, 0.12, "sine", 0.06, { to: 300, a: 0.001 }), tone(110, 0.15, "sine", 0.22, { to: 55 })],
  heavy: [{ k: "crunch", d: 0.12, v: 0.4 }, tone(70, 0.4, "sine", 0.5, { to: 32, a: 0.002 }), noise(0.25, 700, 0.24), tone(140, 0.2, "triangle", 0.24, { to: 50 })],
  bash: [{ k: "metal", d: 0.4, v: 0.08, f: 1600, base: 55 }, tone(95, 0.3, "sine", 0.42, { to: 45, a: 0.002 }), noise(0.12, 900, 0.22)],
  beast: [noise(0.3, 600, 0.2, "bandpass", { q: 1, to: 250 }), tone(110, 0.35, "sawtooth", 0.1, { to: 70, a: 0.02 }), { k: "crunch", d: 0.1, v: 0.3 }],
  quake: [tone(45, 1.0, "sine", 0.6, { to: 25, a: 0.01 }), noise(0.9, 300, 0.3, "lowpass", { a: 0.02 }), { k: "crunch", d: 0.25, v: 0.25 }],
  shout: [tone(150, 0.6, "sawtooth", 0.1, { to: 110, a: 0.03 }), noise(0.6, 700, 0.14, "bandpass", { q: 0.8, a: 0.04 }), tone(75, 0.6, "sine", 0.24)],
  ward: [tone(392, 0.6, "sine", 0.1, { a: 0.02 }), tone(587, 0.6, "sine", 0.07, { a: 0.03 }), { k: "metal", d: 0.6, v: 0.04, f: 2400, base: 67 }, tone(98, 0.4, "sine", 0.2)],
  heal: [tone(523, 0.6, "sine", 0.1), tone(659, 0.6, "sine", 0.09, { at: 0.08 }), tone(784, 0.7, "sine", 0.08, { at: 0.16 }), tone(2093, 0.4, "sine", 0.025, { at: 0.24, a: 0.003 })],
  buff: [tone(392, 0.2, "triangle", 0.08), tone(523, 0.2, "triangle", 0.08, { at: 0.08 }), tone(784, 0.6, "triangle", 0.09, { at: 0.16 }), tone(196, 0.6, "sine", 0.12)],
  time: [tone(1568, 0.6, "sine", 0.05, { to: 784, a: 0.01 }), tone(784, 0.8, "sine", 0.06, { to: 1568, a: 0.2 }), { k: "metal", d: 0.12, v: 0.05, f: 3000, base: 80 }, { k: "metal", d: 0.12, v: 0.05, f: 3000, base: 80, at: 0.25 }],
  mark: [tone(880, 0.3, "sine", 0.07, { a: 0.002 }), tone(1320, 0.3, "sine", 0.05, { at: 0.05, a: 0.002 }), tone(110, 0.3, "sine", 0.18, { to: 80 })],
  smoke: [noise(0.6, 900, 0.18, "lowpass", { to: 300, a: 0.03 }), tone(80, 0.4, "sine", 0.12, { to: 60 })],
  rise: [tone(262, 1.4, "triangle", 0.1, { to: 523, a: 0.3 }), tone(523, 1.4, "sine", 0.08, { to: 1047, a: 0.4 }), noise(1.2, 3000, 0.06, "bandpass", { q: 1, to: 8000, a: 0.4 }), tone(65, 1.2, "sine", 0.2)],
};

/** The steps for a skill's cast or impact at a rank: the base, louder and lower with rank, plus rank III and V layers. */
export function skillSteps(kind: SoundKind, phase: "cast" | "impact", rank: number): Step[] {
  const r = Math.max(1, Math.min(5, rank));
  const base = (phase === "cast" ? CAST[kind] : IMPACT[kind]) ?? [];
  if (base.length === 0) return [];
  const gain = 0.8 + r * 0.08;
  const steps: Step[] = base.map((step) => ({ ...step, v: step.v * gain }));
  if (phase === "impact") {
    // II and IV: a heavier body underneath.
    if (r >= 2) steps.push(tone(62 - r * 3, 0.3 + r * 0.06, "sine", 0.12 + r * 0.04, { to: 34, a: 0.003 }));
    // III: a bright shimmer on top.
    if (r >= 3) steps.push(noise(0.35, 5200, 0.05, "bandpass", { q: 2, to: 9000, at: 0.03 }), tone(1568, 0.4, "sine", 0.03, { at: 0.04, a: 0.002 }));
    // V: a long, deep tail and a ringing high note.
    if (r >= 5) steps.push(tone(41, 1.6, "sine", 0.32, { to: 24, a: 0.01 }), noise(1.4, 260, 0.12, "lowpass", { at: 0.08, a: 0.05 }), tone(2093, 0.9, "sine", 0.025, { at: 0.12, a: 0.003 }));
  }
  return steps;
}
