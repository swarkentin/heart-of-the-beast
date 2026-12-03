// The 3D world (ADR 0044, 0045): reads the scene bridge every frame and draws the room, the enemies, the party (cast
// view) and the effects. It never decides anything about the game - the 2D sprite machine still decides which clip
// an enemy plays and when its move lands, and the combat stage still decides which effects play where - so the 3D
// view and the classic view always show the same fight.
//
// What the 3D world adds on its own is staging: the party walks to the door it chose and on into the next room,
// enemies wait and turn to face it (or drop in, if they are ambushers), the camera leans into blows and kills, and
// a lantern carried by the party throws real shadows.
import type { Pose } from "../../../scripts/pixel-art/rig-types.mjs";
import type { Enemy3D, Fx3D, Room3D, SceneBridge } from "./bridge.ts";
import { basis, depthOf, floorPoint, pointAtDepth, project, REST_CAMERA, SCENE_H, SCENE_W, worldPerScene, type Camera, type View } from "./camera.ts";
import { creatureRig, heroRig, themeDef, type Rig } from "./catalog.ts";
import { BACK_WALL, FRONT_WALL, WALK, type Door } from "./doors.ts";
import { RigRecorder, type RigFrame, type Rgb } from "./extrude.ts";
import { clamp, easeOut, frameScale, lerp, lerp3, lookAt, multiply, perspective, smooth, type Mat4, type Vec3 } from "./math.ts";
import { ParticleSystem, type Axes } from "./particles.ts";
import { blendPose, clipFrame, clipProgress, poseAt, withLife, type ClipState } from "./poses.ts";
import { Renderer, type Lighting, type Sprite } from "./renderer.ts";
import { buildRoom, ROOM, type RoomMesh } from "./room.ts";
import { SkillEffects } from "./skillfx.ts";
import { anticipationMs, signatureFor } from "./signatures.ts";
import type { SkillCue } from "./bridge.ts";
import { playSkillSound } from "../audio";

type ActorRuntime = {
  recorder: RigRecorder;
  rig: Rig;
  fit: number | null;
  clipKey: string;
  last: Pose | null;
  from: Pose | null;
  blendAt: number;
  /** Per-actor phase for the life layer. */
  seed: number;
  /** The last clip seen, to notice when a death starts (for the camera). */
  anim: string;
};

/** A walk between rooms: to the chosen door of the old room (if known), then in through the new room's entrance. */
type Walk = { start: number; exitMs: number; enterMs: number; door: Door | null; boss: boolean; landed: Set<string> };

/** A short camera move: a zoom toward a point of the scene, mirrored onto the 2D overlay so it stays aligned. */
type Beat = { at: number; dur: number; x: number; y: number; zoom: number };

type Layout = { foot: Vec3; k: number; height: number; enemy: Enemy3D };

const BLEND_MS = 140;
const HERO_FEET_Y = 437;
/** Enemies stand further back than the party in the cast view; drawn a little larger so they still loom. */
const CAST_ENEMY_BOOST = 1.3;
const TELEGRAPH_COLORS: Record<string, Rgb> = { ready: [1, 0.72, 0.35], interruptible: [0.45, 0.95, 1] };
const STAGE_CENTER: Vec3 = [0, 0.8, -6];

const hash = (n: number) => { let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16; return (h >>> 0) / 4294967296; };
const hashId = (s: string) => { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return hash(h); };

/** Column-major model matrix: translate(foot) * rotY(yaw) * rotX(tilt) * scale(k) * translate(-ax, ay, 0). */
function rigModel(foot: Vec3, yaw: number, tilt: number, k: number, ax: number, ay: number): Mat4 {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(tilt), sx = Math.sin(tilt);
  const r = [cy, 0, -sy, sy * sx, cx, cy * sx, sy * cx, -sx, cy * cx];
  const m = new Float32Array(16);
  m[0] = r[0] * k; m[1] = r[1] * k; m[2] = r[2] * k;
  m[4] = r[3] * k; m[5] = r[4] * k; m[6] = r[5] * k;
  m[8] = r[6] * k; m[9] = r[7] * k; m[10] = r[8] * k;
  const tx = -ax, ty = ay;
  m[12] = foot[0] + m[0] * tx + m[4] * ty; m[13] = foot[1] + m[1] * tx + m[5] * ty; m[14] = foot[2] + m[2] * tx + m[6] * ty; m[15] = 1;
  return m;
}

const add3 = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const apply = (m: Mat4, x: number, y: number, z: number): Vec3 => [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];

/** A clip-space zoom of `zoom` about NDC point (fx, fy) - the same as scaling the 2D overlay about that point. */
function zoomMatrix(zoom: number, fx: number, fy: number): Mat4 {
  const m = new Float32Array(16);
  m[0] = zoom; m[5] = zoom; m[10] = 1; m[15] = 1; m[12] = (1 - zoom) * fx; m[13] = (1 - zoom) * fy;
  return m;
}

export class World {
  private renderer: Renderer;
  private particles = new ParticleSystem();
  private actors = new Map<string, ActorRuntime>();
  private room: RoomMesh | null = null;
  private oldRoom: RoomMesh | null = null;
  private roomKey = "";
  private roomInfo: Room3D | null = null;
  private view: View;
  private walk: Walk | null = null;
  private dipAt = -1e9;
  private shakes: { at: number; strength: number }[] = [];
  private beats: Beat[] = [];
  private overlayTransform = "";
  private frameHandle = 0;
  private last = performance.now();
  private flameDebt = 0;
  private width = 1;
  private height = 1;
  private cssW = 1;
  private cssH = 1;
  private slowFrames = 0;
  pixelRatio = Math.min(2, window.devicePixelRatio || 1);
  failed = false;
  private lowPower = false;
  private skillFx: SkillEffects;
  private hitstopUntil = 0;
  private lastLayout = new Map<string, Layout>();
  private pendingSkills: SkillCue[] = [];
  private identity = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

  constructor(private canvas: HTMLCanvasElement, private bridge: SceneBridge) {
    this.renderer = new Renderer(canvas);
    this.view = bridge.view;
    this.skillFx = new SkillEffects(this.particles, {
      shake: (strength) => this.shakes.push({ at: performance.now(), strength }),
      beat: (at, zoom, ms) => { if (!this.walk) this.beats.push({ at: performance.now(), dur: ms, ...project(REST_CAMERA[this.view], at), zoom }); },
      hitstop: (ms) => { this.hitstopUntil = Math.max(this.hitstopUntil, performance.now() + ms); },
      // Impacts are sounded by the combat stage in both views; the 3D world adds the sound of a skill leaving.
      sound: (kind, phase, rank) => { if (phase === "cast") playSkillSound(kind, "cast", rank); },
    });
    bridge.supports = (id) => creatureRig(id) !== null;
  }

  resize(cssW: number, cssH: number) {
    this.cssW = Math.max(1, cssW); this.cssH = Math.max(1, cssH);
    this.width = Math.max(1, Math.round(this.cssW * this.pixelRatio));
    this.height = Math.max(1, Math.round(this.cssH * this.pixelRatio));
    if (this.canvas.width !== this.width || this.canvas.height !== this.height) { this.canvas.width = this.width; this.canvas.height = this.height; }
  }

  start() {
    const tick = () => {
      this.frameHandle = requestAnimationFrame(tick);
      try { this.frame(); } catch (error) { console.error("3D view stopped", error); this.failed = true; this.stop(); this.bridge.setReady(false); }
    };
    this.frameHandle = requestAnimationFrame(tick);
  }

  stop() {
    cancelAnimationFrame(this.frameHandle);
    if (this.bridge.overlay) { this.bridge.overlay.style.transform = ""; this.bridge.overlay.style.transformOrigin = ""; this.bridge.overlay.style.opacity = ""; }
  }

  private runtime(key: string, rig: Rig): ActorRuntime {
    let rt = this.actors.get(key);
    if (!rt || rt.rig !== rig) {
      rt = { recorder: new RigRecorder(rig.size), rig, fit: null, clipKey: "", last: null, from: null, blendAt: 0, seed: hashId(key) * 10, anim: "" };
      this.actors.set(key, rt);
    }
    return rt;
  }

  /** Records a rig in a pose (with materials for the pose's glow). */
  private record(rt: ActorRuntime, pose: Pose): RigFrame {
    rt.recorder.begin(rt.rig.materials(pose.glow ?? 0.7));
    rt.rig.draw(rt.recorder, pose, rt.rig.s);
    return rt.recorder.finish();
  }

  /** Height of the rig's resting pose, so the 3D body can be fitted to the sprite's measured height. */
  private fitFor(rt: ActorRuntime, bboxHeight: number): number {
    if (rt.fit === null) {
      const frame = this.record(rt, poseAt("idle", null, 0, 4));
      const h = frame.bounds.maxY - frame.bounds.minY;
      rt.fit = h > 1 ? clamp(bboxHeight / h, 0.75, 1.25) : 1;
    }
    return rt.fit;
  }

  /** The pose for a clip right now, blended from the previous clip for a moment, with a little life on top. */
  private poseFor(rt: ActorRuntime, clip: ClipState | null, now: number, phase = 0): Pose {
    const c: ClipState = clip ?? { anim: "idle", from: 0, to: 3, fps: 6, loop: true, frames: 4, start: -phase };
    const key = c.anim + "@" + c.start;
    const target = poseAt(c.anim, rt.rig.kindFor(c.anim), clipFrame(c, now, this.bridge.reduced), c.frames);
    if (key !== rt.clipKey) {
      rt.from = rt.last;
      rt.blendAt = now;
      rt.clipKey = key;
    }
    const blended = rt.from && !this.bridge.reduced ? blendPose(rt.from, target, (now - rt.blendAt) / BLEND_MS) : target;
    rt.last = blended;
    return withLife(blended, c.anim, now, rt.seed, this.bridge.reduced);
  }

  /** Applies a death style to a recorded frame: crumble and explode scatter the parts, dissolve shrinks them away, melt slumps. */
  private deathFrame(frame: RigFrame, style: string, dp: number, floorUp: number) {
    if (dp <= 0) return;
    const { boxes, spheres, mesh, bounds } = frame;
    const cx = (bounds.minX + bounds.maxX) / 2, cyc = (bounds.minY + bounds.maxY) / 2;
    const shattering = style === "crumble" || style === "explode" || style === "shatter";
    const startAt = style === "explode" ? 0.15 : 0.3;
    const tau = Math.max(0, (dp - startAt) / (1 - startAt));
    let index = 0;
    for (const data of [boxes, spheres]) for (let o = 0; o < data.length; o += 12, index++) {
      if (data[o + 10] > 0) { data[o + 7] *= 1 - dp * 0.7; data[o + 8] *= 1 - dp * 0.7; data[o + 9] *= 1 - dp * 0.7; data[o + 10] = dp > 0.5 ? 0 : 1; }
      if (shattering && tau > 0) {
        const h1 = hash(index * 3 + 1), h2 = hash(index * 3 + 2), h3 = hash(index * 3 + 3), power = style === "explode" ? 2.4 : 1;
        const vx = (data[o] - cx) * 0.9 * power + (h1 - 0.5) * 18 * power, vy = (style === "explode" ? 14 + h2 * 26 : h2 * 8), vz = (h3 - 0.5) * 22 * power;
        const t = tau * 1.1, g = style === "explode" ? 70 : 90;
        data[o] += vx * t; data[o + 2] += vz * t;
        const half = Math.max(data[o + 4], data[o + 3]) * (data === spheres ? 1 : 0.5);
        data[o + 1] = Math.max(floorUp + half * 0.5, data[o + 1] + vy * t - 0.5 * g * t * t);
        data[o + 6] += (h1 - 0.5) * 6 * t;
        const shrink = 1 - 0.3 * tau;
        data[o + 3] *= shrink; data[o + 4] *= shrink; data[o + 5] *= shrink;
      } else if (style === "dissolve") {
        const keep = 1 - smooth((dp - hash(index + 7) * 0.55) / 0.45);
        data[o + 3] *= keep; data[o + 4] *= keep; data[o + 5] *= keep; data[o + 1] += dp * 5;
      } else if (style === "melt") {
        const sx = 1 + 0.9 * dp, sy = Math.max(0.12, 1 - 0.8 * dp);
        data[o] = cx + (data[o] - cx) * sx; data[o + 1] = floorUp + (data[o + 1] - floorUp) * sy; data[o + 3] *= sx; data[o + 4] *= sy;
      }
    }
    for (let o = 0; o < mesh.length; o += 11) {
      if (shattering) {
        mesh[o] = cx + (mesh[o] - cx) * (1 - tau * 0.6);
        mesh[o + 1] = Math.max(floorUp, cyc + (mesh[o + 1] - cyc) * (1 - tau * 0.7) - tau * tau * 30);
      } else if (style === "dissolve") {
        const k = 1 - smooth(dp);
        mesh[o] = cx + (mesh[o] - cx) * k; mesh[o + 1] = cyc + (mesh[o + 1] - cyc) * k + dp * 5; mesh[o + 2] *= k;
      } else if (style === "melt") {
        mesh[o] = cx + (mesh[o] - cx) * (1 + 0.9 * dp); mesh[o + 1] = floorUp + (mesh[o + 1] - floorUp) * Math.max(0.12, 1 - 0.8 * dp);
      }
      if (mesh[o + 9] > 0 && dp > 0.5) mesh[o + 9] = 0;
    }
  }

  /** Builds the room when it changes and starts the walk: to the door the party chose, then into the new room. */
  private setRoom(now: number) {
    const r = this.bridge.room, key = `${r.id}|${r.themeId}|${r.kind}|${(r.exits ?? []).map((e) => e.id).join(",")}`;
    if (key === this.roomKey) { this.roomInfo = r; return; }
    const previous = this.roomInfo, oldRoom = this.room, first = this.roomKey === "", sameRoom = previous?.id === r.id;
    this.roomKey = key;
    this.roomInfo = r;
    const theme = themeDef(r.themeId);
    this.room = buildRoom({ bg: theme.bg, palette: theme.palette, light: theme.light, shadow: theme.shadow, fxc: theme.fxc }, r.kind, r.id, r.exits ?? []);
    if (sameRoom) {
      // Only the exits changed (they appear once a fight is won): rebuild in place, no walk.
      this.renderer.setStatic("room", this.room.mesh);
      this.renderer.setStatic("casters", this.room.casters);
      return;
    }
    let door: Door | null = null;
    if (!first && previous && oldRoom) {
      const index = (previous.exits ?? []).findIndex((exit) => exit.destination === r.id);
      if (index >= 0) door = oldRoom.doors[index] ?? null;
    }
    if (door && oldRoom) {
      this.oldRoom = oldRoom;
      this.renderer.setStatic("room-old", oldRoom.mesh);
      this.renderer.setStatic("casters-old", oldRoom.casters);
    }
    this.renderer.setStatic("room", this.room.mesh);
    this.renderer.setStatic("casters", this.room.casters);
    this.particles.clear();
    this.skillFx.clear();
    this.beats = [];
    if (!first && !this.bridge.reduced) {
      const boss = r.kind === "boss";
      this.walk = { start: now, exitMs: door ? WALK.exitMs : 0, enterMs: boss ? WALK.bossEnterMs : WALK.enterMs, door, boss, landed: new Set() };
    }
  }

  /** Maps a point of the 2D scene to the 3D room: onto the enemy it belongs to, or the party's plane. */
  private toWorld(x: number, y: number, cam: Camera, layout: Map<string, Layout>): Vec3 {
    const partyLine = this.view === "player" ? 470 : 300;
    if (y >= partyLine) {
      const depth = this.view === "player" ? 1.8 : depthOf(cam, floorPoint(cam, SCENE_W / 2, HERO_FEET_Y));
      return pointAtDepth(cam, x, y, depth);
    }
    let best: Layout | null = null, gap = Infinity;
    for (const item of layout.values()) { const d = Math.abs(item.enemy.x - x); if (d < gap) { gap = d; best = item; } }
    if (!best) return pointAtDepth(cam, x, y, depthOf(cam, floorPoint(cam, x, 452)));
    if (this.view === "player") return pointAtDepth(cam, x, y, depthOf(cam, best.foot));
    // The cast view draws enemies smaller than their 2D sprites (true perspective behind the party), so heights
    // are taken as a share of the 2D sprite's height and laid onto the 3D body.
    const share = clamp((best.enemy.floorY - y) / Math.max(1, best.enemy.bboxHeight * best.enemy.scale), -0.2, 1.4);
    const across = (x - best.enemy.x) / Math.max(1, best.enemy.scale) * best.k;
    const b = basis(cam);
    return [best.foot[0] + b.r[0] * across, share * best.height, best.foot[2] + b.r[2] * across];
  }

  /** Where the walk has the camera: heading for the chosen door, or coming in through the entrance. */
  private walkCamera(rest: Camera, now: number): { cam: Camera; exposure: number; phase: "exit" | "enter" | "done"; p: number } {
    const w = this.walk;
    if (!w) return { cam: rest, exposure: 1, phase: "done", p: 1 };
    const t = now - w.start;
    const bob = (p: number, amount: number) => Math.abs(Math.sin(p * Math.PI * 5)) * 0.06 * amount;
    if (t < w.exitMs && w.door) {
      const p = t / w.exitMs, e = smooth(p), d = w.door;
      const eye: Vec3 = [lerp(rest.eye[0], d.x * 0.9, e), lerp(rest.eye[1], 1.65, e) + bob(p, 1), lerp(rest.eye[2], BACK_WALL + 2.2, e)];
      const target: Vec3 = [lerp(rest.target[0], d.x, e), lerp(rest.target[1], 1.5, e), lerp(rest.target[2], BACK_WALL - 4, e)];
      return { cam: { eye, target, fovY: lerp(rest.fovY, REST_CAMERA.player.fovY, e) }, exposure: 1 - smooth((p - 0.6) / 0.4), phase: "exit", p };
    }
    const p = clamp((t - w.exitMs) / w.enterMs, 0, 1);
    if (p >= 1) { this.walk = null; this.oldRoom = null; return { cam: rest, exposure: 1, phase: "done", p: 1 }; }
    const e = easeOut(p);
    // In through the entrance at walking height; in a boss hall, low and looking up at what waits on the dais.
    const startEye: Vec3 = [0, w.boss ? 0.95 : 1.65, FRONT_WALL + 0.4];
    const startTarget: Vec3 = w.boss ? [0, 3.4, BACK_WALL + 4] : [0, 1.4, FRONT_WALL - 8];
    const arc = Math.sin(p * Math.PI) * (w.boss ? 0 : 0.7);
    const eye: Vec3 = [lerp(startEye[0], rest.eye[0], e) + arc, lerp(startEye[1], rest.eye[1], w.boss ? smooth(p) : e) + bob(p, 1 - e), lerp(startEye[2], rest.eye[2], e)];
    const target: Vec3 = lerp3(startTarget, rest.target, w.boss ? smooth(p) : e);
    return { cam: { eye, target, fovY: lerp(REST_CAMERA.player.fovY, rest.fovY, e) }, exposure: smooth(p / 0.28), phase: "enter", p };
  }

  private frame() {
    const now = performance.now(), dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.trackPerformance(dt);
    const bridge = this.bridge, reduced = bridge.reduced;
    if (bridge.view !== this.view) { this.view = bridge.view; this.dipAt = now; this.particles.clear(); this.skillFx.clear(); this.beats = []; }
    this.setRoom(now);
    const view = this.view, rest = REST_CAMERA[view];
    const walk = this.walkCamera(rest, now);
    const room = walk.phase === "exit" && this.oldRoom ? this.oldRoom : this.room!;

    // Camera: the walk (if any), then shakes and a slow sway.
    let cam = walk.cam;
    for (const strength of bridge.shakes.splice(0)) this.shakes.push({ at: now, strength });
    this.shakes = this.shakes.filter((s) => now - s.at < 240);
    if (!reduced) {
      let sx = 0, sy = 0;
      for (const s of this.shakes) { const a = 1 - (now - s.at) / 240; sx += Math.sin(now * 0.09 + s.at) * 0.04 * s.strength * a; sy += Math.cos(now * 0.11) * 0.03 * s.strength * a; }
      const sway = view === "player" ? Math.sin(now * 0.0006) * 0.03 : Math.sin(now * 0.0003) * 0.08;
      cam = { ...cam, eye: [cam.eye[0] + sx + sway, cam.eye[1] + sy, cam.eye[2]], target: [cam.target[0] + sx + sway * 0.5, cam.target[1] + sy, cam.target[2]] };
    }
    const exposure = Math.min(walk.exposure, clamp(0.35 + (now - this.dipAt) / 300, 0, 1));

    // Layout: every enemy stands where its 2D sprite stands (the rest camera), at the sprite's size in the
    // first-person view and in true perspective behind the party in the cast view.
    const heroFoot = floorPoint(rest, SCENE_W / 2, HERO_FEET_Y), heroK = 3 * worldPerScene(rest, heroFoot);
    const layout = new Map<string, Layout>();
    const drawList: { model: Mat4; frame: RigFrame; flash: [number, number, number, number]; dp: number; k: number }[] = [];
    const shadows: Sprite[] = [], glows: Sprite[] = [], rings: Sprite[] = [];
    const showActors = walk.phase !== "exit";
    const enemies = [...bridge.enemies.values()].sort((a, c) => a.order - c.order);
    enemies.forEach((enemy, order) => {
      const rig = creatureRig(enemy.spriteId);
      if (!rig) return;
      const rt = this.runtime(enemy.id, rig), fit = this.fitFor(rt, enemy.bboxHeight);
      const foot = floorPoint(rest, enemy.x, enemy.floorY);
      const k = (view === "player" ? enemy.scale * worldPerScene(rest, foot) : heroK * (enemy.scale / 3) * CAST_ENEMY_BOOST) * fit;
      const pose = this.poseFor(rt, enemy.clip, now);
      const frame = this.record(rt, pose);
      const clip = enemy.clip;
      let dp = 0;
      if (clip?.anim === "death") dp = reduced ? 1 : clipProgress(clip, now);
      else if (!enemy.alive) dp = 1;
      if (clip?.anim === "death" && rt.anim !== "death" && rt.anim !== "" && !reduced) this.beats.push({ at: now, dur: 1100, ...project(rest, [foot[0], 1, foot[2]]), zoom: 1.05 });
      rt.anim = clip?.anim ?? "idle";
      const style = rig.death;
      const floorUp = -(rig.size - 3);
      this.deathFrame(frame, style, dp, floorUp);
      const since = now - enemy.hitAt, hit = reduced ? 0 : clamp(1 - since / 200, 0, 1);
      const recoil = hit * Math.sin(since / 22) * 0.05;
      const tilt = style === "topple" ? -dp * Math.PI * 0.47 : 0;
      const sink = style === "topple" ? Math.max(0, dp - 0.6) * 0.6 : 0;
      // Facing: toward the camera (or the party), with a slow weight shift so the body turns a little.
      let yaw = (view === "player" ? -foot[0] * 0.03 : Math.atan2(heroFoot[0] - foot[0], heroFoot[2] - foot[2]) * 0.6) + (reduced || dp > 0 ? 0 : Math.sin(now / 1300 + rt.seed) * 0.07);
      let lift = 0;
      if (walk.phase === "exit") return;
      if (walk.phase === "enter" && this.walk) {
        if (enemy.ambush) {
          // Ambushers are nowhere to be seen until the party is well inside; then they drop from the dark.
          const dropAt = WALK.ambushAt + order * 0.06, q = (walk.p - dropAt) / 0.2;
          if (q < 0) return;
          lift = Math.max(0, 1 - q * q) * 5;
          if (q >= 1 && !this.walk.landed.has(enemy.id)) {
            this.walk.landed.add(enemy.id);
            this.particles.emit("impact", "physical", [foot[0], 0.05, foot[2]], undefined, 500, 3, this.axes(cam), 1);
            this.shakes.push({ at: now, strength: 2 });
          }
        } else {
          // Everyone else is already waiting, and turns to face the party as it comes in.
          const turn = 1 - smooth((walk.p - 0.35) / 0.4);
          yaw += turn * (hashId(enemy.id) > 0.5 ? 1 : -1) * 0.9;
        }
      }
      const footAt: Vec3 = [foot[0] + recoil, foot[1] - sink + lift, foot[2]];
      const model = rigModel(footAt, yaw, tilt, k, rig.size / 2, rig.size - 3);
      const height = (frame.bounds.maxY - floorUp) * k;
      layout.set(enemy.id, { foot, k, height, enemy });
      drawList.push({ model, frame, flash: [1, 1, 1, hit * 0.45], dp, k });
      if (dp < 1) shadows.push({ p: [foot[0], 0.02, foot[2]], size: Math.max(0.5, (frame.bounds.maxX - frame.bounds.minX) * k * 0.5) * (1 - Math.min(1, lift / 5) * 0.6), color: [0, 0, 0], alpha: 0.45 * (1 - dp) });
      if (enemy.telegraph !== "none" && dp === 0 && lift === 0) {
        const pulse = reduced ? 1 : 0.75 + 0.25 * Math.sin(now / 140);
        rings.push({ p: [foot[0], 0.03, foot[2]], size: Math.max(0.7, (frame.bounds.maxX - frame.bounds.minX) * k * 0.62), color: TELEGRAPH_COLORS[enemy.telegraph], alpha: 0.6 * pulse });
      }
    });
    for (const key of [...this.actors.keys()]) if (!bridge.enemies.has(key) && !key.startsWith("hero:")) this.actors.delete(key);

    // The party, seen from behind in the cast view.
    if (view === "cast" && showActors) {
      const n = bridge.heroes.length;
      bridge.heroes.forEach((hero, i) => {
        const rig = heroRig(hero.classId, hero.tier, hero.variant);
        if (!rig) return;
        const rt = this.runtime("hero:" + hero.id, rig);
        const x = SCENE_W / 2 + (i - (n - 1) / 2) * 120;
        const foot = floorPoint(rest, x, HERO_FEET_Y), k = 3 * worldPerScene(rest, foot);
        const pose = hero.alive ? this.poseFor(rt, null, now, i * 333) : { ...poseAt("idle", null, 0, 4), crouch: 12, lean: 8, aLy: 13, aRy: 13, glow: 0.05 };
        const frame = this.record(rt, pose);
        const yaw = Math.PI + (foot[0] > 0.2 ? 0.45 : foot[0] < -0.2 ? -0.45 : 0);
        drawList.push({ model: rigModel(foot, yaw, 0, k, 32, 61), frame, flash: [0.25, 0.27, 0.35, hero.alive ? 0 : 0.45], dp: 0, k });
        shadows.push({ p: [foot[0], 0.02, foot[2]], size: 0.7, color: [0, 0, 0], alpha: 0.5 });
      });
    }

    // Effects from the combat stage, and the camera leaning into them.
    for (const fx of bridge.fxQueue.splice(0)) this.spawnFx(fx, rest, layout, this.axes(cam), now);
    if (layout.size > 0) this.lastLayout = layout;
    this.pendingSkills.push(...bridge.skillQueue.splice(0));
    this.pendingSkills = this.pendingSkills.filter((cue) => !this.startSkill(cue, rest, now));
    this.torchFlames(dt, room, reduced, now);
    // Hit-stop: on a big blow the sparks and debris hang in the air for a moment.
    const fxDt = now < this.hitstopUntil ? dt * 0.12 : dt;
    if (!reduced) this.particles.update(fxDt);
    this.skillFx.update(now / 1000, fxDt, cam.eye, this.axes(cam));

    // The camera's zoom: combat beats, a lean toward the doorway with the most votes, and a slow drift.
    const zoom = this.zoom(now, view, reduced);
    this.mirrorOverlay(zoom, walk.phase === "exit" ? 0 : walk.phase === "enter" ? smooth((walk.p - 0.78) / 0.22) : 1);
    const b = basis(cam);
    const [fw, fh] = this.frameSize();
    const proj = multiply(zoomMatrix(zoom.zoom, ((zoom.x / SCENE_W) * 2 - 1) * fw / this.width, (1 - (zoom.y / SCENE_H) * 2) * fh / this.height), multiply(frameScale(fw, fh, this.width, this.height), perspective(cam.fovY, SCENE_W / SCENE_H, 0.1, 80)));
    const viewProj = multiply(proj, lookAt(cam.eye, cam.target));

    // Lights: the party's lantern (with shadows), effect flashes, lit doorways, and the flickering sconces.
    const lanternAt: Vec3 = walk.phase === "done" ? (view === "player" ? [-2.3, 3.4, 1.0] : [0.4, 4.4, 0.2]) : [cam.eye[0] - 1.4, cam.eye[1] + 1.4, cam.eye[2] + 0.4];
    const lights: Lighting["lights"] = this.particles.lights.map((l) => ({ p: l.p, color: l.color, intensity: Math.min(4, l.intensity * (1 - l.age / Math.max(1e-4, l.life)) * 1.1) }));
    const info = this.roomInfo;
    if (walk.phase !== "exit" && info?.exitsOpen && info.exits?.length) {
      const max = Math.max(1, ...Object.values(info.exitVotes ?? {}));
      room.doors.forEach((door) => {
        const votes = info.exitVotes?.[door.id] ?? 0, mine = info.myExit === door.id;
        if (votes === 0 && !mine) return;
        const pulse = reduced ? 1 : 0.8 + 0.2 * Math.sin(now / 260);
        const weight = (votes / max) * 0.8 + (mine ? 0.4 : 0);
        lights.push({ p: [door.x, 1.6, BACK_WALL + 1.2], color: room.accent, intensity: (1.2 + weight * 2.2) * pulse });
        rings.push({ p: [door.x, 0.04, BACK_WALL + 1.1], size: door.width * 1.5, color: mine ? [1, 0.85, 0.5] : room.accent, alpha: 0.4 + weight * 0.5 });
      });
    }
    const torches = room.torches.map((t) => {
      const s = now / 1000 + t.seed;
      const flicker = reduced ? 1 : 0.78 + 0.14 * Math.sin(s * 9.1) * Math.sin(s * 3.7) + 0.1 * Math.sin(s * 23.3) + 0.06 * Math.sin(s * 41);
      return { p: [t.p[0] + (reduced ? 0 : Math.sin(s * 13) * 0.03), t.p[1] + 0.05, t.p[2]] as Vec3, color: t.color, intensity: 2.1 * flicker };
    });
    const focus = walk.phase === "done" ? STAGE_CENTER : cam.target;
    torches.sort((a, c) => Math.hypot(a.p[0] - focus[0], a.p[2] - focus[2]) - Math.hypot(c.p[0] - focus[0], c.p[2] - focus[2]));
    for (const t of torches) if (lights.length < 8) lights.push(t);
    const lighting: Lighting = {
      sky: room.ambientSky, ground: room.ambientGround, rim: [0.5, 0.55, 0.7], fog: room.fog, fogDensity: 0.045, eye: cam.eye, exposure, halfWidth: ROOM.halfWidth,
      lantern: { p: lanternAt, color: room.lantern, intensity: 5.5 }, lights,
    };

    const r = this.renderer;
    const roomKey = walk.phase === "exit" && this.oldRoom ? "room-old" : "room", castersKey = walk.phase === "exit" && this.oldRoom ? "casters-old" : "casters";
    if (r.beginShadow(multiply(perspective((105 * Math.PI) / 180, 1, 0.4, 40), lookAt(lanternAt, walk.phase === "done" ? STAGE_CENTER : cam.target)))) {
      r.shadowStatic(castersKey);
      for (const item of drawList) r.shadowRig(item.model, item.frame.boxes, item.frame.spheres, item.frame.mesh);
      r.endShadow();
    }
    r.begin(this.width, this.height, room.fog, viewProj, now / 1000);
    r.drawStatic(roomKey, lighting);
    r.drawSprites(shadows, b.r, b.u, 1, exposure, cam.eye, lighting.fogDensity);
    r.drawSprites(rings, b.r, b.u, 2, exposure, cam.eye, lighting.fogDensity);
    const outlineColor: Rgb = room.fog.map((v) => v * 0.3) as Rgb;
    for (const item of drawList) {
      r.drawRig(item.model, item.frame.boxes, item.frame.spheres, item.frame.mesh, lighting, item.flash, 0.5, outlineColor);
      const g = item.frame.glows;
      for (let o = 0; o < g.length; o += 7) glows.push({ p: apply(item.model, g[o], g[o + 1], g[o + 2]), size: clamp(g[o + 6] * item.k * 1.8, 0.06, 0.55), color: [g[o + 3], g[o + 4], g[o + 5]], alpha: 0.22 * (1 - item.dp) });
    }
    for (let o = 0; o < room.glows.length; o += 7) glows.push({ p: [room.glows[o], room.glows[o + 1], room.glows[o + 2]], size: room.glows[o + 6] * 2.2, color: [room.glows[o + 3], room.glows[o + 4], room.glows[o + 5]], alpha: 0.6 + 0.15 * Math.sin(now / 300) });
    for (const t of torches) glows.push({ p: t.p, size: 0.55 + 0.12 * t.intensity / 2.4, color: t.color, alpha: 0.3 * t.intensity / 2.4 });
    for (const p of this.particles.particles) {
      const life = p.age / p.life;
      glows.push({ p: p.p, size: Math.max(0.01, p.size + p.grow * p.age), color: p.color, alpha: p.alpha * (1 - life * life) });
    }
    const sfx = this.skillFx;
    if (sfx.solids.length > 0) r.drawRig(this.identity, new Float32Array(0), new Float32Array(0), sfx.solids.view(), lighting, [0, 0, 0, 0], 0, outlineColor);
    r.drawSprites(sfx.decals, b.r, b.u, 1, exposure, cam.eye, lighting.fogDensity);
    r.drawSprites(sfx.rings, b.r, b.u, 2, exposure, cam.eye, lighting.fogDensity);
    r.drawSprites(sfx.smoke, b.r, b.u, 3, exposure, cam.eye, lighting.fogDensity);
    r.drawGlow(sfx.glow.view(), exposure, cam.eye, lighting.fogDensity);
    r.drawSprites(glows, b.r, b.u, 0, exposure, cam.eye, lighting.fogDensity);
    r.end(room.accent);
    if (!bridge.ready) bridge.setReady(true);
  }

  /** Where an adventurer's skill leaves from: your own hand in first person, a teammate's side, or the hero's body. */
  private actorOrigin(actorId: string | undefined, rest: Camera): Vec3 {
    const heroes = this.bridge.heroes, index = Math.max(0, heroes.findIndex((h) => h.id === actorId));
    if (this.view === "player") {
      if (!actorId || actorId === this.bridge.selfId) return pointAtDepth(rest, 300, 492, 1.6);
      const others = heroes.filter((h) => h.id !== this.bridge.selfId), i = Math.max(0, others.findIndex((h) => h.id === actorId));
      return pointAtDepth(rest, i % 2 ? 1000 : 100, 560, 2.2);
    }
    return add3(this.heroFoot(index, heroes.length, rest), [0, 1.1, 0]);
  }

  private heroFoot(index: number, count: number, rest: Camera): Vec3 {
    return floorPoint(rest, SCENE_W / 2 + (index - (Math.max(1, count) - 1) / 2) * 120, HERO_FEET_Y);
  }

  /** Starts a skill's signature once it is time (and its target's place is known); returns true when consumed. */
  private startSkill(cue: SkillCue, rest: Camera, now: number): boolean {
    const sig = signatureFor(cue.skill), lead = anticipationMs(sig, cue.rank);
    if (now < cue.at - lead - 50) return false;
    if (now > cue.at + 400) return true;
    const from = this.actorOrigin(cue.actorId, rest), seed = Math.floor(cue.at) % 100000;
    if (sig.scope === "target") {
      const target = cue.enemyId ? this.lastLayout.get(cue.enemyId) : undefined;
      if (!target) return true;
      const centre: Vec3 = [target.foot[0], Math.max(0.5, target.height * 0.55), target.foot[2]];
      const previous = cue.previousEnemyId ? this.lastLayout.get(cue.previousEnemyId) : undefined;
      const chainFrom: Vec3 | undefined = previous ? [previous.foot[0], Math.max(0.5, previous.height * 0.55), previous.foot[2]] : undefined;
      this.skillFx.start({ sig, rank: cue.rank, impactAt: cue.at / 1000, lead: lead / 1000, from, to: centre, ground: target.foot, chainFrom, critical: cue.critical, firstPerson: false, seed });
      return true;
    }
    // Party casts: in first person, your own, the party's, or one aimed at you appears before your eyes; a
    // teammate's private shield does not. In the cast view it plays on the hero (or the whole party).
    const self = this.bridge.selfId, heroes = this.bridge.heroes;
    if (this.view === "player") {
      const mine = sig.scope === "party" || (sig.scope === "self" && (!cue.actorId || cue.actorId === self)) || (sig.scope === "ally" && (cue.playerId ?? cue.actorId) === self);
      if (!mine) return true;
      this.skillFx.start({ sig, rank: cue.rank, impactAt: cue.at / 1000, lead: lead / 1000, from, to: from, ground: [0, 0, 0], firstPerson: true, seed });
      return true;
    }
    const who = sig.scope === "ally" ? cue.playerId ?? cue.actorId : cue.actorId;
    const ground = sig.scope === "party" ? this.heroFoot((heroes.length - 1) / 2, heroes.length, rest) : this.heroFoot(Math.max(0, heroes.findIndex((h) => h.id === who)), heroes.length, rest);
    this.skillFx.start({ sig, rank: cue.rank, impactAt: cue.at / 1000, lead: lead / 1000, from, to: add3(ground, [0, 1, 0]), ground, firstPerson: false, seed });
    return true;
  }

  private axes(cam: Camera): Axes {
    const b = basis(cam);
    return { right: b.r, up: b.u, forward: b.f };
  }

  /** The current zoom (combat beats, the voted doorway, a slow drift), in scene units. */
  private zoom(now: number, view: View, reduced: boolean): { zoom: number; x: number; y: number } {
    if (reduced || this.walk) return { zoom: 1, x: SCENE_W / 2, y: SCENE_H / 2 };
    this.beats = this.beats.filter((beat) => now - beat.at < beat.dur);
    let zoom = 1, x = SCENE_W / 2, y = SCENE_H / 2, weight = 0;
    for (const beat of this.beats) {
      const t = (now - beat.at) / beat.dur, env = Math.sin(Math.PI * Math.min(1, t * 1.15)) ** 2;
      const z = (beat.zoom - 1) * env;
      if (z > zoom - 1) { zoom = 1 + z; x = beat.x; y = beat.y; weight = env; }
    }
    const info = this.roomInfo;
    if (weight === 0 && info?.exitsOpen && info.exits && info.exits.length > 1 && this.room) {
      // While choosing a path, the view leans toward the doorway with the most votes.
      const votes = info.exitVotes ?? {};
      let best: Door | null = null, most = 0;
      for (const door of this.room.doors) { const v = (votes[door.id] ?? 0) + (info.myExit === door.id ? 0.5 : 0); if (v > most) { most = v; best = door; } }
      if (best) { const p = project(REST_CAMERA[view], [best.x, 1.8, BACK_WALL]); return { zoom: 1.05, x: p.x, y: p.y }; }
    }
    if (weight === 0 && view === "cast") return { zoom: 1 + 0.02 * (0.5 + 0.5 * Math.sin(now / 4000)), x: SCENE_W / 2, y: SCENE_H * 0.45 };
    return { zoom, x, y };
  }

  /** Scales the 2D overlay (nameplates, intents, click targets) about the same point, so it stays on the 3D scene. */
  private mirrorOverlay(z: { zoom: number; x: number; y: number }, opacity: number) {
    const el = this.bridge.overlay;
    if (!el) return;
    // The overlay (nameplates, intents) is hidden during a walk and comes up as the party arrives.
    const o = opacity >= 1 ? "" : opacity.toFixed(3);
    if (el.style.opacity !== o) el.style.opacity = o;
    const value = z.zoom === 1 ? "" : `scale(${z.zoom.toFixed(4)})`;
    const s = Math.min(this.cssW / SCENE_W, this.cssH / SCENE_H), ox = (this.cssW - SCENE_W * s) / 2, oy = (this.cssH - SCENE_H * s) / 2;
    const origin = `${(ox + z.x * s).toFixed(1)}px ${(oy + z.y * s).toFixed(1)}px`;
    const next = value ? value + "|" + origin : "";
    if (next === this.overlayTransform) return;
    this.overlayTransform = next;
    el.style.transformOrigin = value ? origin : "";
    el.style.transform = value;
  }

  private spawnFx(fx: Fx3D, cam: Camera, layout: Map<string, Layout>, axes: Axes, now: number) {
    if (fx.kind === "screenHit") return;
    const from = this.toWorld(fx.x, fx.y, cam, layout);
    const to = fx.x2 !== undefined && fx.y2 !== undefined && !["smear", "charge", "flare", "ward"].includes(fx.kind) ? this.toWorld(fx.x2, fx.y2, cam, layout) : undefined;
    // Ground effects (slams, summons) land on the floor under the point.
    if (fx.kind === "impact" || fx.kind === "summon") from[1] = 0.05;
    // Effects are sized by how far away they happen, so a hit on a far enemy and a blow landing on the party in
    // front of the camera both look the right size on screen.
    const unit = clamp(depthOf(cam, from) * (this.view === "player" ? 0.21 : 0.085), 0.3, 1.4);
    this.particles.emit(fx.kind, fx.el, from, to, fx.dur, fx.p, axes, unit);
    // The camera leans in: toward the enemy that is acting, or punches toward where a blow lands.
    const partyLine = this.view === "player" ? 470 : 300;
    if (fx.y < partyLine && to && (fx.y2 ?? 0) >= partyLine) this.beats.push({ at: now, dur: 520, x: fx.x, y: fx.y, zoom: 1.06 });
    else if (fx.y < partyLine && ["spark", "slash", "claw", "impact", "zap", "cross"].includes(fx.kind)) this.beats.push({ at: now, dur: 260, x: fx.x, y: fx.y, zoom: 1.03 + 0.006 * fx.p });
  }

  private torchFlames(dt: number, room: RoomMesh, reduced: boolean, now: number) {
    if (reduced || room.torches.length === 0) return;
    this.flameDebt += dt * 34 * room.torches.length;
    while (this.flameDebt >= 1) {
      this.flameDebt -= 1;
      const t = room.torches[Math.floor(Math.random() * room.torches.length)];
      const gust = Math.sin(now / 700 + t.seed) * 0.12;
      const core: Rgb = [Math.min(1, t.color[0] * 1.2 + 0.25), Math.min(1, t.color[1] * 1.15 + 0.2), Math.min(1, t.color[2] + 0.1)];
      const hot = Math.random() > 0.55;
      this.particles.spawn([t.p[0] + (Math.random() - 0.5) * 0.1, t.p[1] - 0.05, t.p[2] + (Math.random() - 0.5) * 0.1], [gust + (Math.random() - 0.5) * 0.15, 0.7 + Math.random() * 0.7, 0], 0.3 + Math.random() * 0.3, hot ? 0.13 : 0.18 + Math.random() * 0.08, hot ? core : t.color, { drag: 1.4, grow: -0.3 });
      if (Math.random() < 0.04) this.particles.spawn([t.p[0], t.p[1] + 0.1, t.p[2]], [(Math.random() - 0.5) * 0.4, 1.4 + Math.random(), (Math.random() - 0.5) * 0.4], 0.9, 0.035, core, { drag: 0.4, gravity: -0.3 });
    }
  }

  /** The 1100x620 drawing's size inside the canvas, as the SVG fits it ("meet"), in device pixels. */
  private frameSize(): [number, number] {
    const s = Math.min(this.width / SCENE_W, this.height / SCENE_H);
    return [SCENE_W * s, SCENE_H * s];
  }

  /** Drops the resolution on devices that cannot keep up, rather than stuttering. */
  private trackPerformance(dt: number) {
    if (dt > 0.034) this.slowFrames++;
    else this.slowFrames = Math.max(0, this.slowFrames - 1);
    if (this.slowFrames > 90 && this.pixelRatio > 0.75) {
      this.pixelRatio = Math.max(0.75, this.pixelRatio * 0.75);
      this.slowFrames = 0;
      this.resize(this.cssW, this.cssH);
    } else if (this.slowFrames > 90 && !this.lowPower) {
      // Still too slow at the lowest resolution: drop the shadows and the bloom.
      this.lowPower = true;
      this.slowFrames = 0;
      this.renderer.lowPower();
    }
  }
}
