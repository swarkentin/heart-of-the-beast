// The 3D world (ADR 0044): reads the scene bridge every frame and draws the room, the enemies, the party (cast
// view) and the effects. It never decides anything about the game - the 2D sprite machine still decides which clip
// an enemy plays and when its move lands, and the combat stage still decides which effects play where - so the 3D
// view and the classic view always show the same fight.
import type { Pose } from "../../../scripts/pixel-art/rig-types.mjs";
import type { Enemy3D, Fx3D, SceneBridge } from "./bridge.ts";
import { basis, depthOf, floorPoint, mixCamera, pointAtDepth, REST_CAMERA, SCENE_H, SCENE_W, worldPerScene, type Camera, type View } from "./camera.ts";
import { creatureRig, heroRig, themeDef, type Rig } from "./catalog.ts";
import { RigRecorder, type RigFrame, type Rgb } from "./extrude.ts";
import { clamp, easeOut, frameScale, lookAt, multiply, perspective, smooth, type Mat4, type Vec3 } from "./math.ts";
import { ParticleSystem, type Axes } from "./particles.ts";
import { blendPose, clipFrame, clipProgress, poseAt, type ClipState } from "./poses.ts";
import { Renderer, type Lighting, type Sprite } from "./renderer.ts";
import { buildRoom, type RoomMesh } from "./room.ts";

type ActorRuntime = {
  recorder: RigRecorder;
  rig: Rig;
  fit: number | null;
  clipKey: string;
  last: Pose | null;
  from: Pose | null;
  blendAt: number;
};

const BLEND_MS = 140;
const HERO_FEET_Y = 437;
/** Enemies stand further back than the party in the cast view; drawn a little larger so they still loom. */
const CAST_ENEMY_BOOST = 1.3;
const TELEGRAPH_COLORS: Record<string, Rgb> = { ready: [1, 0.72, 0.35], interruptible: [0.45, 0.95, 1] };

const hash = (n: number) => { let h = Math.imul(n ^ 0x9e3779b9, 0x85ebca6b); h ^= h >>> 13; h = Math.imul(h, 0xc2b2ae35); h ^= h >>> 16; return (h >>> 0) / 4294967296; };

/** Column-major model matrix: translate(foot) * rotY(yaw) * rotX(tilt) * scale(k) * translate(-ax, ay, 0). */
function rigModel(foot: Vec3, yaw: number, tilt: number, k: number, ax: number, ay: number): Mat4 {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cx = Math.cos(tilt), sx = Math.sin(tilt);
  // R = Ry * Rx
  const r = [cy, 0, -sy, sy * sx, cx, cy * sx, sy * cx, -sx, cy * cx];
  const m = new Float32Array(16);
  m[0] = r[0] * k; m[1] = r[1] * k; m[2] = r[2] * k;
  m[4] = r[3] * k; m[5] = r[4] * k; m[6] = r[5] * k;
  m[8] = r[6] * k; m[9] = r[7] * k; m[10] = r[8] * k;
  const tx = -ax, ty = ay;
  m[12] = foot[0] + m[0] * tx + m[4] * ty; m[13] = foot[1] + m[1] * tx + m[5] * ty; m[14] = foot[2] + m[2] * tx + m[6] * ty; m[15] = 1;
  return m;
}

const apply = (m: Mat4, x: number, y: number, z: number): Vec3 => [m[0] * x + m[4] * y + m[8] * z + m[12], m[1] * x + m[5] * y + m[9] * z + m[13], m[2] * x + m[6] * y + m[10] * z + m[14]];

export class World {
  private renderer: Renderer;
  private particles = new ParticleSystem();
  private actors = new Map<string, ActorRuntime>();
  private room: RoomMesh | null = null;
  private roomKey = "";
  private view: View;
  private walkAt = -1e9;
  private dipAt = -1e9;
  private shakes: { at: number; strength: number }[] = [];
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

  constructor(private canvas: HTMLCanvasElement, private bridge: SceneBridge) {
    this.renderer = new Renderer(canvas);
    this.view = bridge.view;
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

  stop() { cancelAnimationFrame(this.frameHandle); }

  /** The camera of a view at rest: where the 2D layout is matched. */
  private rest(view: View): Camera { return REST_CAMERA[view]; }

  private runtime(key: string, rig: Rig): ActorRuntime {
    let rt = this.actors.get(key);
    if (!rt || rt.rig !== rig) {
      rt = { recorder: new RigRecorder(rig.size), rig, fit: null, clipKey: "", last: null, from: null, blendAt: 0 };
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

  /** The pose for a clip right now, blended from the previous clip for a moment so moves flow into each other. */
  private poseFor(rt: ActorRuntime, clip: ClipState | null, now: number): Pose {
    const c: ClipState = clip ?? { anim: "idle", from: 0, to: 3, fps: 6, loop: true, frames: 4, start: 0 };
    const key = c.anim + "@" + c.start;
    const target = poseAt(c.anim, rt.rig.kindFor(c.anim), clipFrame(c, now, this.bridge.reduced), c.frames);
    if (key !== rt.clipKey) {
      rt.from = rt.last;
      rt.blendAt = now;
      rt.clipKey = key;
    }
    const pose = rt.from && !this.bridge.reduced ? blendPose(rt.from, target, (now - rt.blendAt) / BLEND_MS) : target;
    rt.last = pose;
    return pose;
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
    for (const data of [boxes, spheres]) for (let o = 0; o < data.length; o += 11, index++) {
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
    for (let o = 0; o < mesh.length; o += 10) {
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

  private setRoom(now: number) {
    const r = this.bridge.room, key = `${r.id}|${r.themeId}|${r.kind}`;
    if (key === this.roomKey) return;
    const first = this.roomKey === "";
    this.roomKey = key;
    const theme = themeDef(r.themeId);
    this.room = buildRoom({ bg: theme.bg, palette: theme.palette, light: theme.light, shadow: theme.shadow, fxc: theme.fxc }, r.kind, r.id);
    this.renderer.setStatic("floor", this.room.floor);
    this.renderer.setStatic("walls", this.room.walls);
    this.renderer.setStatic("props", this.room.props);
    this.particles.clear();
    if (!first) this.walkAt = now;
  }

  /** Maps a point of the 2D scene to the 3D room: onto the enemy it belongs to, or the party's plane. */
  private toWorld(x: number, y: number, cam: Camera, layout: Map<string, { foot: Vec3; k: number; height: number; enemy: Enemy3D }>): Vec3 {
    const partyLine = this.view === "player" ? 470 : 300;
    if (y >= partyLine) {
      const depth = this.view === "player" ? 1.8 : depthOf(cam, floorPoint(cam, SCENE_W / 2, HERO_FEET_Y));
      return pointAtDepth(cam, x, y, depth);
    }
    let best: { foot: Vec3; k: number; height: number; enemy: Enemy3D } | null = null, gap = Infinity;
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

  private frame() {
    const now = performance.now(), dt = Math.min(0.05, (now - this.last) / 1000);
    this.last = now;
    this.trackPerformance(dt);
    const bridge = this.bridge, reduced = bridge.reduced;
    if (bridge.view !== this.view) { this.view = bridge.view; this.dipAt = now; this.particles.clear(); }
    this.setRoom(now);
    const room = this.room!;
    const view = this.view, rest = this.rest(view);

    // Camera: the rest camera, walked in through the doorway after a room change, with shakes and a slight sway.
    let cam = rest;
    const walk = reduced ? 1 : clamp((now - this.walkAt) / 1000, 0, 1);
    if (walk < 1) {
      const e = easeOut(walk), back = (1 - e) * 3.4, bob = Math.sin(walk * Math.PI * 4) * 0.05 * (1 - e);
      cam = { ...rest, eye: [rest.eye[0], rest.eye[1] + bob, rest.eye[2] + back], target: [rest.target[0], rest.target[1] + bob, rest.target[2] + back] };
    }
    for (const strength of bridge.shakes.splice(0)) this.shakes.push({ at: now, strength });
    this.shakes = this.shakes.filter((s) => now - s.at < 220);
    if (!reduced) {
      let sx = 0, sy = 0;
      for (const s of this.shakes) { const a = 1 - (now - s.at) / 220; sx += Math.sin(now * 0.09 + s.at) * 0.035 * s.strength * a; sy += Math.cos(now * 0.11) * 0.025 * s.strength * a; }
      const sway = view === "player" ? Math.sin(now * 0.0006) * 0.03 : Math.sin(now * 0.0003) * 0.08;
      cam = mixCamera(cam, { ...cam, eye: [cam.eye[0] + sx + sway, cam.eye[1] + sy, cam.eye[2]], target: [cam.target[0] + sx + sway * 0.5, cam.target[1] + sy, cam.target[2]] }, 1);
    }
    const exposure = Math.min(reduced ? 1 : clamp((now - this.walkAt) / 550, 0, 1), clamp(0.35 + (now - this.dipAt) / 300, 0, 1), 1);

    const b = basis(cam);
    const axes: Axes = { right: b.r, up: b.u, forward: b.f };
    const proj = multiply(frameScale(...this.frameSize(), this.width, this.height), perspective(cam.fovY, SCENE_W / SCENE_H, 0.1, 80));
    const viewProj = multiply(proj, lookAt(cam.eye, cam.target));

    // Layout: every enemy stands where its 2D sprite stands (the rest camera), at the sprite's size in the
    // first-person view and in true perspective behind the party in the cast view.
    const heroFoot = floorPoint(rest, SCENE_W / 2, HERO_FEET_Y), heroK = 3 * worldPerScene(rest, heroFoot);
    const layout = new Map<string, { foot: Vec3; k: number; height: number; enemy: Enemy3D }>();
    const drawList: { model: Mat4; frame: RigFrame; flash: [number, number, number, number]; dp: number; k: number; foot: Vec3 }[] = [];
    const shadows: Sprite[] = [], glows: Sprite[] = [], rings: Sprite[] = [];
    for (const enemy of [...bridge.enemies.values()].sort((a, c) => a.order - c.order)) {
      const rig = creatureRig(enemy.spriteId);
      if (!rig) continue;
      const rt = this.runtime(enemy.id, rig), fit = this.fitFor(rt, enemy.bboxHeight);
      const foot = floorPoint(rest, enemy.x, enemy.floorY);
      const k = (view === "player" ? enemy.scale * worldPerScene(rest, foot) : heroK * (enemy.scale / 3) * CAST_ENEMY_BOOST) * fit;
      const pose = this.poseFor(rt, enemy.clip, now);
      const frame = this.record(rt, pose);
      const clip = enemy.clip;
      let dp = 0;
      if (clip?.anim === "death") dp = reduced ? 1 : clipProgress(clip, now);
      else if (!enemy.alive) dp = 1;
      const style = rig.death;
      const floorUp = -(rig.size - 3);
      this.deathFrame(frame, style, dp, floorUp);
      const since = now - enemy.hitAt, hit = reduced ? 0 : clamp(1 - since / 200, 0, 1);
      const recoil = hit * Math.sin(since / 22) * 0.05;
      const tilt = style === "topple" ? -dp * Math.PI * 0.47 : 0;
      const sink = style === "topple" ? Math.max(0, dp - 0.6) * 0.6 : 0;
      const yaw = view === "player" ? -foot[0] * 0.03 : Math.atan2(heroFoot[0] - foot[0], heroFoot[2] - foot[2]) * 0.6;
      const footAt: Vec3 = [foot[0] + recoil, foot[1] - sink, foot[2]];
      const model = rigModel(footAt, yaw, tilt, k, rig.size / 2, rig.size - 3);
      const height = (frame.bounds.maxY - floorUp) * k;
      layout.set(enemy.id, { foot, k, height, enemy });
      drawList.push({ model, frame, flash: [1, 1, 1, hit * 0.7], dp, k, foot });
      if (dp < 1) shadows.push({ p: [foot[0], 0.02, foot[2]], size: Math.max(0.5, (frame.bounds.maxX - frame.bounds.minX) * k * 0.55), color: [0, 0, 0], alpha: 0.55 * (1 - dp) });
      if (enemy.telegraph !== "none" && dp === 0) {
        const pulse = reduced ? 1 : 0.75 + 0.25 * Math.sin(now / 140);
        rings.push({ p: [foot[0], 0.03, foot[2]], size: Math.max(0.7, (frame.bounds.maxX - frame.bounds.minX) * k * 0.62), color: TELEGRAPH_COLORS[enemy.telegraph], alpha: 0.6 * pulse });
      }
    }
    for (const key of [...this.actors.keys()]) if (!bridge.enemies.has(key) && !key.startsWith("hero:")) this.actors.delete(key);

    // The party, seen from behind in the cast view.
    if (view === "cast") {
      const n = bridge.heroes.length;
      bridge.heroes.forEach((hero, i) => {
        const rig = heroRig(hero.classId, hero.tier, hero.variant);
        if (!rig) return;
        const rt = this.runtime("hero:" + hero.id, rig);
        const x = SCENE_W / 2 + (i - (n - 1) / 2) * 120;
        const foot = floorPoint(rest, x, HERO_FEET_Y), k = 3 * worldPerScene(rest, foot);
        const pose = hero.alive ? this.poseFor(rt, null, now + i * 333) : { ...poseAt("idle", null, 0, 4), crouch: 12, lean: 8, aLy: 13, aRy: 13, glow: 0.05 };
        const frame = this.record(rt, pose);
        const yaw = Math.PI + (foot[0] > 0.2 ? 0.45 : foot[0] < -0.2 ? -0.45 : 0);
        drawList.push({ model: rigModel(foot, yaw, 0, k, 32, 61), frame, flash: [0.25, 0.27, 0.35, hero.alive ? 0 : 0.45], dp: 0, k, foot });
        shadows.push({ p: [foot[0], 0.02, foot[2]], size: 0.75, color: [0, 0, 0], alpha: 0.6 });
      });
    }

    // Effects from the combat stage.
    for (const fx of bridge.fxQueue.splice(0)) this.spawnFx(fx, rest, layout, axes);
    this.torchFlames(dt, room, reduced);
    if (!reduced) this.particles.update(dt);

    // Lights: the effect flashes first, then the torches nearest the fight, flickering.
    const lights: Lighting["lights"] = this.particles.lights.map((l) => ({ p: l.p, color: l.color, intensity: l.intensity * (1 - l.age / l.life) * 2 }));
    const torches = room.torches.map((t, i) => ({ p: t.p, color: t.color, intensity: (reduced ? 2.2 : 2.1 + 0.35 * Math.sin(now / 90 + i * 1.7) + 0.2 * Math.sin(now / 37 + i)) }));
    torches.sort((a, c) => Math.abs(a.p[2] - cam.target[2]) - Math.abs(c.p[2] - cam.target[2]));
    for (const t of torches) if (lights.length < 10) lights.push(t);
    const lighting: Lighting = {
      sky: room.ambientSky, ground: room.ambientGround, key: room.key, keyDir: [0.35, -0.8, -0.45], rim: [0.55, 0.6, 0.75],
      fog: room.fog, fogNear: 9, fogFar: 26, eye: cam.eye, exposure, lights,
    };

    const r = this.renderer;
    r.begin(this.width, this.height, room.fog, viewProj);
    r.drawStatic("floor", lighting, 1);
    r.drawStatic("walls", lighting, 2);
    r.drawStatic("props", lighting, 0);
    r.drawSprites(shadows, b.r, b.u, 1, exposure, cam.eye, lighting.fogFar);
    r.drawSprites(rings, b.r, b.u, 2, exposure, cam.eye, lighting.fogFar);
    const outlineColor: Rgb = room.fog.map((v) => v * 0.35) as Rgb;
    for (const item of drawList) {
      r.drawRig(item.model, item.frame.boxes, item.frame.spheres, item.frame.mesh, lighting, item.flash, 0.55, outlineColor);
      const g = item.frame.glows;
      for (let o = 0; o < g.length; o += 7) glows.push({ p: apply(item.model, g[o], g[o + 1], g[o + 2]), size: clamp(g[o + 6] * item.k * 1.8, 0.06, 0.55), color: [g[o + 3], g[o + 4], g[o + 5]], alpha: 0.22 * (1 - item.dp) });
    }
    for (let o = 0; o < room.glows.length; o += 7) glows.push({ p: [room.glows[o], room.glows[o + 1], room.glows[o + 2]], size: room.glows[o + 6] * 2.2, color: [room.glows[o + 3], room.glows[o + 4], room.glows[o + 5]], alpha: 0.6 + 0.15 * Math.sin(now / 300) });
    for (const t of room.torches) glows.push({ p: t.p, size: 0.8, color: t.color, alpha: 0.22 });
    for (const p of this.particles.particles) {
      const life = p.age / p.life;
      glows.push({ p: p.p, size: Math.max(0.01, p.size + p.grow * p.age), color: p.color, alpha: p.alpha * (1 - life * life) });
    }
    r.drawSprites(glows, b.r, b.u, 0, exposure, cam.eye, lighting.fogFar);
    if (!bridge.ready) bridge.setReady(true);
  }

  private spawnFx(fx: Fx3D, cam: Camera, layout: Map<string, { foot: Vec3; k: number; height: number; enemy: Enemy3D }>, axes: Axes) {
    if (fx.kind === "screenHit") return;
    const from = this.toWorld(fx.x, fx.y, cam, layout);
    const to = fx.x2 !== undefined && fx.y2 !== undefined && !["smear", "charge", "flare", "ward"].includes(fx.kind) ? this.toWorld(fx.x2, fx.y2, cam, layout) : undefined;
    // Ground effects (slams, summons) land on the floor under the point.
    if (fx.kind === "impact" || fx.kind === "summon") from[1] = 0.05;
    // Effects are sized by how far away they happen, so a hit on a far enemy and a blow landing on the party in
    // front of the camera both look the right size on screen.
    const unit = clamp(depthOf(cam, from) * (this.view === "player" ? 0.21 : 0.085), 0.3, 1.4);
    this.particles.emit(fx.kind, fx.el, from, to, fx.dur, fx.p, axes, unit);
  }

  private torchFlames(dt: number, room: RoomMesh, reduced: boolean) {
    if (reduced) return;
    this.flameDebt += dt * 26 * room.torches.length;
    while (this.flameDebt >= 1) {
      this.flameDebt -= 1;
      const t = room.torches[Math.floor(Math.random() * room.torches.length)];
      if (!t) break;
      const core: Rgb = [Math.min(1, t.color[0] * 1.2 + 0.2), Math.min(1, t.color[1] * 1.2 + 0.2), Math.min(1, t.color[2] * 1.1 + 0.15)];
      this.particles.spawn([t.p[0] + (Math.random() - 0.5) * 0.12, t.p[1], t.p[2] + (Math.random() - 0.5) * 0.12], [(Math.random() - 0.5) * 0.15, 0.8 + Math.random() * 0.6, 0], 0.35 + Math.random() * 0.25, 0.1 + Math.random() * 0.08, Math.random() > 0.5 ? core : t.color, { drag: 1, grow: -0.12 });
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
    }
  }
}
