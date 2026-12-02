// Run with: npm run test:ui
// The 3D scene (ADR 0044) must stand every actor exactly where its 2D sprite stands, so the SVG overlay's
// nameplates, intents and click targets stay on it; and every rig in the bestiary must draw in 3D.
import assert from "node:assert/strict";
import { test } from "node:test";
import { floorPoint, project, REST_CAMERA, worldPerScene, type View } from "./camera.ts";
import { RigRecorder, triangulate } from "./extrude.ts";
import { creatureRig, heroRig } from "./catalog.ts";
import { blendPose, clipFrame, poseAt, type ClipState } from "./poses.ts";
import { ParticleSystem } from "./particles.ts";
import { buildRoom } from "./room.ts";
import { themes } from "../../../scripts/pixel-art/themes/index.mjs";
import { heroes } from "../../../scripts/pixel-art/heroes.mjs";
import { enemyX, STAGE_FLOOR_Y } from "../monsters/layout.ts";

const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) < eps;

test("enemies stand on the floor exactly where their 2D sprites stand, in both views", () => {
  for (const view of ["player", "cast"] as View[]) {
    const cam = REST_CAMERA[view];
    for (let count = 1; count <= 6; count++) for (let i = 0; i < count; i++) {
      const x = enemyX(view, count, i), y = STAGE_FLOOR_Y[view];
      const foot = floorPoint(cam, x, y);
      assert.ok(near(foot[1], 0), "on the floor");
      assert.ok(foot[2] < cam.eye[2], "in front of the camera");
      const back = project(cam, foot);
      assert.ok(near(back.x, x, 1e-6) && near(back.y, y, 1e-6), `${view} ${count}/${i} projects back to (${x}, ${y})`);
    }
  }
});

test("the first-person floor line is a few steps ahead and things further away look smaller", () => {
  const cam = REST_CAMERA.player;
  const enemy = floorPoint(cam, 550, STAGE_FLOOR_Y.player), closer = floorPoint(cam, 550, 560);
  assert.ok(enemy[2] < -3 && enemy[2] > -8);
  assert.ok(worldPerScene(cam, enemy) > worldPerScene(cam, closer));
});

test("every creature and hero rig draws in 3D in every animation", () => {
  let creatures = 0;
  for (const theme of themes) for (const cr of theme.creatures) {
    const rig = creatureRig(`${theme.id}/${cr.id}`);
    assert.ok(rig, `${theme.id}/${cr.id} has a rig`);
    const rec = new RigRecorder(rig.size);
    for (const anim of ["idle", "hit", "attack", "special", "death"] as const) {
      const pose = poseAt(anim, rig.kindFor(anim), 2.5, anim === "idle" ? 4 : 6);
      rec.begin(rig.materials(pose.glow));
      rig.draw(rec, pose, rig.s);
      const frame = rec.finish();
      assert.ok(frame.boxes.length + frame.spheres.length + frame.mesh.length > 0, `${theme.id}/${cr.id} ${anim} draws something`);
      for (const v of [...frame.boxes, ...frame.spheres, ...frame.mesh]) assert.ok(Number.isFinite(v), `${theme.id}/${cr.id} ${anim} is finite`);
    }
    creatures++;
  }
  assert.ok(creatures > 100);
  for (const h of heroes) for (const tier of [1, 3, 6]) {
    const rig = heroRig(h.id, tier, "ember");
    assert.ok(rig);
    const rec = new RigRecorder(64);
    rec.begin(rig.materials(0.7));
    rig.draw(rec, poseAt("idle", null, 1, 4), 1);
    assert.ok(rec.finish().boxes.length > 0, `${h.id} tier ${tier}`);
  }
  assert.equal(creatureRig("nowhere/nothing"), null);
  assert.equal(creatureRig(undefined), null);
});

test("later parts sit in front of earlier ones, as they paint over them in 2D", () => {
  const rec = new RigRecorder(64).begin({ a: { rgb: [1, 0, 0], emissive: false }, b: { rgb: [0, 1, 0], emissive: true } });
  rec.part().rect(10, 10, 30, 30, "a");
  rec.part().rect(20, 20, 4, 4, "b");
  const frame = rec.finish();
  const front = (o: number) => frame.boxes[o + 2] + frame.boxes[o + 5] / 2;
  assert.ok(front(11) > front(0), "the small later box's face is ahead of the big earlier box's");
  assert.equal(frame.glows.length, 7, "emissive parts are listed as glows");
  assert.ok(frame.bounds.maxY > frame.bounds.minY && frame.bounds.maxY <= -10 + 1e-9, "y points up (art y is negated)");
});

test("polygons are triangulated, concave ones included", () => {
  assert.equal(triangulate([[0, 0], [4, 0], [4, 4], [0, 4]]).length, 6);
  const arrow = [[0, 0], [4, 2], [0, 4], [1, 2]];
  const tris = triangulate(arrow);
  assert.equal(tris.length, 6);
  let area = 0;
  for (let i = 0; i < tris.length; i += 3) {
    const [a, b, c] = [arrow[tris[i]], arrow[tris[i + 1]], arrow[tris[i + 2]]];
    area += Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
  }
  assert.ok(near(area, 6), "the triangles cover the arrow exactly once");
  assert.deepEqual(triangulate([[0, 0], [1, 1]]), []);
});

test("clips run continuously, loop or hold, and blends move smoothly between poses", () => {
  const idle: ClipState = { anim: "idle", from: 0, to: 3, fps: 6, loop: true, frames: 4, start: 0 };
  assert.ok(near(clipFrame(idle, 500, false), 3));
  assert.ok(near(clipFrame(idle, 1000, false), 2), "loops back round");
  const act: ClipState = { anim: "attack", from: 2, to: 5, fps: 10, loop: false, frames: 6, start: 0 };
  assert.ok(near(clipFrame(act, 150, false), 3.5), "between frames, not stepped");
  assert.equal(clipFrame(act, 5000, false), 5, "one-shots hold their last frame");
  assert.equal(clipFrame(act, 150, true), 5, "reduced motion shows the clip's resting frame");
  const a = poseAt("attack", "slash", 2, 6), b = poseAt("attack", "slash", 3, 6), half = blendPose(a, b, 0.5);
  assert.ok(near(half.aRx, (a.aRx + b.aRx) / 2));
  assert.equal(blendPose(a, b, 1), b);
});

test("effects emit particles and light, then finish", () => {
  const sys = new ParticleSystem();
  const axes = { right: [1, 0, 0] as [number, number, number], up: [0, 1, 0] as [number, number, number], forward: [0, 0, -1] as [number, number, number] };
  for (const kind of ["spark", "slash", "claw", "impact", "bolt", "zap", "wave", "shield", "heal", "drain", "summon", "cloud", "cross", "shards"] as const) {
    sys.emit(kind, "fire", [0, 1, -5], [0, 1, -1], 600, 3, axes, 1);
  }
  for (let i = 0; i < 20; i++) sys.update(1 / 60);
  assert.ok(sys.particles.length > 100, "bursts and trails");
  assert.ok(sys.lights.length > 0, "flashes light the room");
  for (let i = 0; i < 200; i++) sys.update(1 / 30);
  assert.equal(sys.emitters.length, 0);
  assert.equal(sys.particles.length, 0);
  assert.equal(sys.lights.length, 0);
});

test("every theme builds a room of every kind, the same way each time", () => {
  for (const theme of themes) for (const kind of ["entry", "corridor", "event", "boss", "vault"] as const) {
    const room = buildRoom(theme, kind, "d1-m01");
    assert.ok(room.floor.length > 0 && room.walls.length > 0 && room.props.length > 0);
    assert.ok(room.torches.length >= 2, `${theme.id} ${kind} is lit`);
    for (const v of room.props) assert.ok(Number.isFinite(v));
  }
  const a = buildRoom(themes[0], "corridor", "seed"), b = buildRoom(themes[0], "corridor", "seed");
  assert.deepEqual([...a.props], [...b.props]);
});
