# 0046: Skill signatures in the 3D scene, growing with rank

Status: accepted (the 3D scene is still an opt-in beta, ADR 0044)

## Context

Play-testing said spell and weapon effects did not look like what they were. The arcanist's Meteor did not look
like a meteor. Ranking a skill up made little visible difference, in either view. The pixel FX layer (ADR 0024) has
a dozen generic effect kinds (spark, slash, bolt, wave…) shared by every skill. Rank flourishes (ADR 0043) only add
a spark at rank III and a wave or impact at rank V. The 3D scene inherited that.

## Decision

**Every skill has a signature.** `frontend/src/world3d/signatures.ts` maps each of the 92 skill ids to one of 30
signatures, with a palette and a scope (on the target, the actor, an ally or the party):

- **Magic:** meteor, fireball, arcane orb, chain lightning, frost spikes, flame, poison, holy light.
- **Bows:** arrow, volley.
- **Melee:** slash, twin slash, cleave, smash, thrust, bash, knives, claws, stampede, quake.
- **Support:** shout, shield, dome, heal, empower, time warp, mark, sigil, smoke, resurrect.

Unlisted skills get a guess from their name. A test checks that every skill in the game has an entry.

**3D draws signatures with real things in the world** (`world3d/skillfx.ts`):

- **Solid pieces** lit like the room: a burning rock, arrows with heads and fletching, spinning blades, ice spikes
  out of the floor, rubble that bounces.
- **Glowing geometry:** slash ribbons, light columns, shockwave rings across the floor, domes brightest at their
  rim, forked lightning.
- **Particles, smoke and scorch marks.**
- **Flashes of light** that light the room.

For example, Meteor is a burning rock that enters at the top of the view, falls on a slant trailing fire and smoke,
and craters the floor: fireball, shockwave, debris, then a scorched, glowing crater.

**Projectiles land with their damage.** When the round is planned, the combat stage announces each skill hit and when
it will land, with its rank. A signature that needs flight time starts its flight that much earlier: a meteor up to
1.1 s, a volley 0.5 s, a fireball 0.4 s, an arrow 0.2 s. To make room, a round with such skills starts its hits that
much later, but only in 3D. Chain lightning jumps from the previous target of the same cast. Skills cast on the party
(shields, heals, banners) have no hit, so they are announced for their actor's turn.

**Every signature grows with rank.**

- Each rank makes the effect larger, brighter and longer.
- **Rank III** adds a layer: three meteors instead of one, an outer shockwave, a third spiral around an orb, glowing
  arrows, an after-image under a slash, a second rune ring.
- **Rank V** adds a finisher: a pillar of fire from the crater and burning ground, a piercing streak out of the
  target's back, ghost arrows, the target encased in ice, a burst ring.
- **Big blows (rank IV and up, or crits)** get a moment of hit-stop, where sparks and debris hang in the air, plus a
  stronger shake and a camera lean toward the target.

A test plays every signature to completion at ranks I and V and checks that it draws more at V.

**Where effects come from.** In first person your own skills leave from your casting hand and a teammate's from the
side of the view. In the cast view they leave from the hero who cast them, so a friend's Meteor or Volley shows too.
Party casts show before your eyes in first person when they cover you (your own, the party's, or an ally cast on
you). In the cast view they play on the hero or over the whole party.

**Sound grows with rank, in both views** (`music/skillSounds.ts`). Every signature has an impact sound, and
projectiles also have a cast sound (a meteor's rising roar, a bow's twang). Both are built from the existing synth
steps. Rank II and IV add a heavier body, III adds a shimmer, and V adds a long, deep tail. Skill hits now use their
skill's sound instead of the theme's generic impact. Party casts, which had no sound, now have one.

**What stays the same.** Damage, timing within the round and rules are unchanged. In classic graphics the pixel
effects are unchanged; only the sounds are new. Reduced motion keeps the 2D static markers and never delays hits.

## Consequences

- New skills need a line in `SIGNATURES`; the test fails until they have one.
- The scene preview (`?scene-preview`) can cast any skill at any rank, at one foe or all.
- Flash lights from effects are capped, so a rank V area spell on several enemies lights the room without washing it
  out.

## Revisit when

- Players can say which skills still feel the same across ranks. The signatures are data and easy to retune.
- The first-person arms (still 2D) move to 3D; they could then carry the wind-up of each signature.

## Screenshots

Rank I (left) and rank V (right): Meteor in flight and landing, Fireball, Volley.

![Skills at rank I and rank V](../images/3d-skill-ranks.jpg)
