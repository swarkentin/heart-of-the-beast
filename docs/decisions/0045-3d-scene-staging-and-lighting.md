# 0045: 3D scene staging, lighting, and fixes to death and waiting animations

Status: accepted (the 3D scene is still an opt-in beta, ADR 0044)

## Context

Play-testing the first 3D scene (ADR 0044) raised four points:

1. **Deaths flip-flopped.** An enemy would show as dead, stand up, then die again. The pixel art did it too, but in 3D
   it was jarring. Cause: as soon as a snapshot said 0 health, the sprite jumped to its final death frame. The
   killing blow's hit cue then played the recoil, and the defeat cue then restarted the death from frame 0.
2. **Moving between rooms added little.** The camera only pushed in. There were no doorways for the exits, and no
   sense of walking into a room where enemies were waiting, or of being ambushed.
3. **Enemies froze while waiting for the party.** A readied move held its wind-up frame without moving for the whole
   decision window, in both views.
4. **The scene looked plain.** Flat lighting, no shadows, untextured walls and floors, odd-looking enemies, a fixed
   camera.

## Decision

### Animation fixes (both views)

- **An enemy falls once.** At 0 health the enemy stays staggered on its last recoil frame until its defeat cue (the
  killing blow landing), then plays its death and holds it. A death never restarts, and late hit or defeat cues
  change nothing. If no defeat cue arrives within 4 s (a missed event), it falls on its own. An enemy that comes
  back to life (a rebirth) stands up again, and the stage stops counting it as already defeated, so it can fall
  again.
- **Waiting enemies move.** After the wind-up plays, a readied move becomes a slow sway between its last two wind-up
  frames instead of a frozen pose. Idle loops are offset per enemy so a group does not bob in step. In 3D, a
  "life" layer adds breathing, a weight shift and a glow pulse on top of any clip except death, each enemy on its
  own phase.

### Staging (3D)

- **One doorway per exit.** The back wall has a doorway for each of the room's exits, spread across the wall. Each
  has a stone frame, a dark passage beyond, and a stair down for the way to the next floor. While the party chooses,
  each exit's name hangs over its doorway in the overlay. Doorways with votes glow in the theme's accent colour, the
  player's own vote glows warm, and the view leans toward the doorway with the most votes.
- **The walk.** On a room change, the party walks to the doorway it chose (0.75 s, in the old room) and fades out.
  It then comes in through the new room's entrance in the front wall (1.5 s) and settles where the fight is framed.
  Boss halls get a low, slower entrance that looks up at the dais (2.1 s). Enemies are already waiting and turn to
  face the party as it arrives. **Ambushers** (enemies with the `ambush` modifier) are not there at first: they drop
  in from above near the end of the walk, with a burst of dust and a jolt. The overlay (nameplates, intents) is
  hidden during the walk, and the 3D world fades it back in as the party arrives. Reduced motion skips the walk.
- **Camera beats.** When an enemy acts, the camera leans toward it. It punches toward where a blow lands, and slowly
  pushes in on an enemy as it dies. The cast view drifts very slightly. Every beat is a zoom about a point of the
  scene, and the 2D overlay gets the same zoom (a CSS transform on the SVG), so nameplates and click targets stay on
  the bodies. Reduced motion turns beats off.

### Look (3D)

- **A lantern that casts shadows.** The party carries the key light. It casts shadows through a 1024² shadow map,
  with soft-edged lookups. Enemies, pillars, braziers and rubble cast shadows on the floor and walls.
- **Flickering sconces.** Iron sconces hold wooden torches. Their light flickers with layered noise and moves
  slightly; flames and embers rise from them and drift with a slow draught.
- **Procedural textured surfaces.** Each vertex of a room carries a material id. The fragment shader textures them
  with screen-space derivative bump mapping: bevelled flagstones with grout and a few cracks, bricks, stone blocks
  with moss low on the walls, wood grain, iron and cloth. Floors darken toward the walls and walls darken near the
  floor. No image assets are used.
- **Rounder creatures.** Box edges shade as if rounded, parts further back get a little ambient occlusion, creatures
  get a soft highlight and darken toward the floor. The rim light now applies to creatures only.
- **Post-processing.** The scene renders multisampled into a framebuffer, then gets bloom on bright parts, a
  vignette, a light grade toward the theme's colour, and dithering. Rooms got a ceiling, timber beams and an
  entrance.
- **Performance fallback.** On devices that cannot keep up, the renderer first lowers the resolution, then turns
  off shadows, multisampling and bloom.

## Consequences

- The animation fixes change the classic view too, for the better: no flip-flop, no frozen wind-ups. The 2D
  timing of impacts and defeats is unchanged.
- `Scene` now takes the room's exits, whether they are open, the votes and the player's own vote. `RunScreen`
  passes them in. The 2D scene ignores them.
- Mesh vertices are now 11 floats (material id added) and instances 12 (occlusion added).
- The scene preview (`?scene-preview`) can set the number of exits, open them, vote, walk through any door, and toggle
  ambushers.
- Tests cover door layout and label placement in both views, the sway of a held telegraph, the life layer, and
  rooms with exits.
- Each frame now has a shadow pass and post-processing. Real-device frame rates still need checking (ADR 0044).

## Screenshots

![Lit first-person view](../images/3d-lit-first-person.jpg)
![Cast view choosing between three doorways](../images/3d-cast-doors.jpg)
![Walking into an ambush](../images/3d-ambush-walk.jpg)
![Boss hall entrance](../images/3d-boss-entrance.jpg)
