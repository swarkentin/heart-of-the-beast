// Run with: npm run test:ui
// Every skill has a 3D signature (ADR 0046) that draws at every rank, grows with rank, and finishes; every skill
// sound layers up with rank.
import assert from "node:assert/strict";
import { test } from "node:test";
import { SKILL_ICON_ORDER } from "../skillIcons.gen.ts";
import { anticipationMs, isPartySignature, SIGNATURES, signatureFor, SOUND_OF, type SignatureKind, type SoundKind } from "./signatures.ts";
import { SkillEffects } from "./skillfx.ts";
import { ParticleSystem } from "./particles.ts";
import { skillSteps } from "../music/skillSounds.ts";
import type { Vec3 } from "./math.ts";

test("every skill in the game has a signature", () => {
  for (const id of SKILL_ICON_ORDER) assert.ok(SIGNATURES[id], `${id} has a 3D signature`);
  assert.equal(SIGNATURES["arcanist.meteor"].kind, "meteor", "the meteor is a meteor");
  assert.equal(signatureFor("newclass.frost-nova").kind, "frost", "new skills get a fitting guess");
  assert.equal(signatureFor(undefined).kind, "smash");
});

test("projectiles leave early enough to be seen, and party casts are told apart", () => {
  assert.ok(anticipationMs(SIGNATURES["arcanist.meteor"], 5) >= 900, "a meteor falls for most of a second");
  assert.ok(anticipationMs(SIGNATURES["ranger.quick-shot"], 1) > anticipationMs(SIGNATURES["assassin.twin-slash"], 1), "arrows fly, blades do not");
  assert.ok(isPartySignature(SIGNATURES["cleric.divine-aegis"]));
  assert.ok(!isPartySignature(SIGNATURES["arcanist.fireball"]));
});

/** Runs one signature to completion and measures how much it drew at its busiest. */
function play(kind: SignatureKind, rank: number, firstPerson: boolean) {
  const particles = new ParticleSystem(), calls = { shake: 0, sound: 0 };
  const fx = new SkillEffects(particles, { shake: () => calls.shake++, beat: () => {}, hitstop: () => {}, sound: () => calls.sound++ });
  const sig = Object.values(SIGNATURES).find((s) => s.kind === kind)!;
  const lead = anticipationMs(sig, rank) / 1000, from: Vec3 = [0, 1.5, -1], to: Vec3 = [0.5, 1, -5], ground: Vec3 = [0.5, 0, -5];
  fx.start({ sig, rank, impactAt: lead, lead, from, to, ground, firstPerson, seed: 3 });
  const axes = { right: [1, 0, 0] as Vec3, up: [0, 1, 0] as Vec3, forward: [0, 0, -1] as Vec3 };
  let most = 0, steps = 0;
  for (let t = 0; fx.active > 0 && steps < 400; t += 1 / 30, steps++) {
    fx.update(t, 1 / 30, [0, 1.6, 0], axes);
    particles.update(1 / 30);
    for (const v of [...fx.glow.view(), ...fx.solids.view()]) assert.ok(Number.isFinite(v), `${kind} geometry is finite`);
    most = Math.max(most, fx.glow.length + fx.solids.length + particles.particles.length * 8 + (fx.smoke.length + fx.decals.length + fx.rings.length) * 8);
  }
  assert.equal(fx.active, 0, `${kind} finishes`);
  return { most, calls };
}

test("every signature draws, finishes, and grows with rank", () => {
  const kinds = [...new Set(Object.values(SIGNATURES).map((s) => s.kind))];
  for (const kind of kinds) {
    const low = play(kind, 1, false), high = play(kind, 5, false);
    assert.ok(low.most > 0, `${kind} draws something at rank I`);
    assert.ok(high.most > low.most, `${kind} is bigger at rank V (${low.most} -> ${high.most})`);
    assert.ok(low.calls.sound > 0, `${kind} sounds as it is cast`);
    if (isPartySignature(Object.values(SIGNATURES).find((s) => s.kind === kind)!)) assert.ok(play(kind, 3, true).most > 0, `${kind} shows in first person`);
  }
});

test("skill sounds exist for every signature and layer up with rank", () => {
  const kinds = new Set<SoundKind>(Object.values(SOUND_OF));
  for (const kind of kinds) {
    const one = skillSteps(kind, "impact", 1), three = skillSteps(kind, "impact", 3), five = skillSteps(kind, "impact", 5);
    assert.ok(one.length > 0, `${kind} has an impact sound`);
    assert.ok(three.length > one.length && five.length > three.length, `${kind} gains layers at III and V`);
    const loud = (steps: typeof one) => steps.reduce((sum, s) => sum + s.v, 0);
    assert.ok(loud(five) > loud(one), `${kind} is fuller at rank V`);
  }
  assert.ok(skillSteps("boom", "cast", 3).length > 0, "a meteor roars as it falls");
});
