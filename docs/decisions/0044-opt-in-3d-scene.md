# 0044: An opt-in 3D scene, drawn from the same rigs

Status: accepted (beta, behind a per-device setting); staging, lighting and animation fixes in ADR 0045

## Context

The game area is a pixel-art scene: a backdrop PNG per theme and room kind, sprite sheets baked from procedural
rigs (ADR 0022, 0024), and pixel-rectangle effects (ADR 0024). Younger players raised on Roblox and similar games
expect a chunky 3D look, fluid animation, a camera that moves between rooms and glowing effects. We want to try that
without giving up the pixel art, without forking the game, and without touching rules or balance.

ADR 0006 chose a first-person-inspired camera "not as a commitment to true 3D". ADR 0005 said to revisit the
rendering pipeline once the composition was validated. This decision is that revisit, as an experiment players opt
into.

## Decision

**A presentation-only option.** A per-device setting, `3D SCENE (BETA)` in the menu (stored as `hotb-graphics`
in local storage; `?graphics=3d` or `?graphics=classic` overrides it for one visit), swaps the scene's pixel-art
backdrop, sprites and effects for a WebGL2 scene. Everything else stays as it is: the run screen, portraits, intents,
nameplates, health bars, damage numbers, click targets, the first-person arms and the combat log. The server, rules
and balance never see the setting, and players in one party can each choose. Classic stays the default. A browser
without WebGL2 never shows the option. If WebGL fails or the context is lost, the scene falls back to pixel art.

**Same rigs, in 3D.** The pixel-art pipeline draws every creature and hero by calling `rect`, `ell`, `poly`,
`line` and `limb` on a canvas, part by part, in a pose made of named parameters. The 3D view runs those same draw
functions (`scripts/pixel-art/themes`, `heroes.mjs`) in the browser against a recorder (`frontend/src/world3d/extrude.ts`)
that turns rectangles into boxes, ellipses into ellipsoids, thick lines into rounded bars and polygons into extruded
prisms. Each part's front face sits on its own layer, so later parts are in front exactly as they paint over earlier
ones in 2D. The result is the same creature with chunky, toy-like volume and the sprites' dark outline (an
inverted hull). So **every** creature that has sprite art also has a 3D form, with no 3D modelling, and a new monster
made with the existing skills appears in 3D for free. To make that possible, `color.mjs` now holds the colour helpers
that `heroes.mjs` needs, so the rigs no longer import the node-only engine. The pipeline's output is unchanged
(`art:verify` passes).

**Fluid animation from the same poses.** The sprite sheets bake 4-6 frames per animation. The 3D view samples the
same pose library (`anim.mjs`) continuously and blends between clips for 140 ms, so moves flow instead of stepping.

**The 2D stage still decides everything.** The enemy sprite machine (ADR 0024) keeps running in 3D mode and still
decides which clip plays and when a move's impact lands. It reports each clip to the 3D world through a small bridge
(`world3d/bridge.ts`). `EnemyStage` still turns combat events into a timeline and still picks each effect. In 3D mode it
hands the effect to the bridge instead of the pixel FX layer. So the two views always show the same fight, and the
choreography, the actor heuristic and the timings stay in one place.

**Placement matches the 2D layout.** Each view has a rest camera (`world3d/camera.ts`). Every enemy stands where the
ray through its 2D foot point meets the floor. In the first-person view it is drawn at its sprite's on-screen size,
fitted to the sprite's measured height, so nameplates, intents and click targets stay on it. In the cast view the
camera is raised behind the party. The party appears in 3D, seen from behind, and enemies stand in true perspective
beyond them. Nameplates there sit under the feet, as before. The canvas fills the whole stage, and the 1100x620
drawing sits inside it exactly where the SVG letterboxes it. The 3D room also fills the bars around it.

**Rooms, transitions and effects.** Each theme and backdrop kind (entry, corridor, event, boss, vault) gets a
procedural room built from its palette: tiled floor, brick walls, pillars with torches, a doorway, a boss dais with
banners and braziers, vault chests (`world3d/room.ts`). A room change walks the camera in through the doorway while
the overlay fades back in. Effects become additive particle bursts, trails, rings and flashes of light in the same
element colours (`world3d/particles.ts`). Telegraphed moves also get a glowing ring on the floor. Death styles carry
over: crumble and explode scatter the parts into rubble, dissolve shrinks them away, melt slumps and topple falls.

**No new dependency.** The renderer is about 400 lines of WebGL2 (instanced primitives, meshes, sprites, one lighting
model). That keeps the lockfile and CI unchanged and the cost down. The whole 3D chunk, with every rig, is about
80 KB gzipped, and it loads only when the 3D scene is on. It halves the resolution on devices that cannot keep up.

**Accessibility.** With reduced motion the 3D view holds each clip's resting pose, does not move the camera and
leaves effects to the 2D static markers (ADR 0024). Telegraphs still never rely on animation alone.

**Play-test page.** `?scene-preview` opens the real run-screen `Scene` with any theme, room kind, view, enemy count or
boss. It has buttons that fire hits, enemy attacks, party-wide moves and defeats through the real choreography, and
a classic/3D switch, all without a server.

## Consequences

- The classic scene is unchanged for anyone who does not opt in. The only shared-code changes are a clip callback
  in the sprite machine, an early hand-off in `EnemyStage.spawn`, and the bridge provider in `Scene`.
- New monsters, heroes and themes need no 3D work. A rig that draws badly in 3D, because it relies on overpainting a
  large shape with a same-colour detail, is fixed in its draw function, which also keeps the 2D art honest.
- What stays 2D in 3D mode: the first-person arms and their effects, scene props (shop, camp fire, vault treasure),
  the heart aura, the red damage frame, and the floating numbers. Each is a follow-up candidate.
- The cast view's enemies are smaller than their 2D sprites (perspective), so effects aimed at them are mapped onto
  the 3D body by height share rather than by screen position.
- Unit tests (`world3d/world3d.test.ts`, in `test:ui`) pin the layout match (every enemy projects back onto its 2D
  foot point in both views), check that every creature and hero draws in every animation, and cover the triangulator,
  continuous clips, effects and rooms.

## Revisit when

- Playtests with younger players say whether 3D is preferred; if it is, consider it as the default on capable devices.
- Real-device frame rates are known (the resolution fallback is a guess); consider fewer outline passes or merged
  draws if phones struggle.
- We want 3D arms, props and a spectator camera that moves (ADR 0006's dynamic cast camera) — the world already has
  the camera blend for it.

## Screenshots

First-person view (Catacombs, a slash landing) · cast view (Infernal Citadel boss hall) · the 8-bit Arcade's
block-map sprites, which become voxels:

![First-person 3D view](../images/3d-scene-first-person.jpg)
![Cast 3D view](../images/3d-scene-cast.jpg)
![Arcade in 3D](../images/3d-scene-arcade.jpg)
