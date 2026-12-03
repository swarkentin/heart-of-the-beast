// The thin, always-loaded link between the 2D scene and the opt-in 3D renderer (ADR 0044). The scene, the enemy
// sprites and the combat stage write what they would have drawn here - which room, which enemies in which clip,
// which effects - and the lazily-loaded 3D world reads it every frame. Nothing here touches WebGL, and when no
// world is attached (classic graphics, or 3D failed) nobody reads it and the 2D drawing carries on as before.
import { createContext, useContext, useSyncExternalStore } from "react";
import type { Element } from "../fx/elements";
import type { FxKind } from "../fx/render";
import type { ClipState } from "./poses";

export type Enemy3D = {
  id: string;
  spriteId?: string;
  /** Where the 2D sprite stands, in scene units. */
  x: number;
  floorY: number;
  /** The 2D sprite's scale (scene units per art pixel) and its idle bounding-box height in art pixels. */
  scale: number;
  bboxHeight: number;
  clip: ClipState | null;
  alive: boolean;
  /** performance.now() of the last hit, for the flash and recoil. */
  hitAt: number;
  telegraph: "none" | "ready" | "interruptible";
  lesser: boolean;
  /** Ambushers are hidden as the party walks in, then drop into the room. */
  ambush?: boolean;
  order: number;
};

export type Hero3D = { id: string; classId?: string; tier: number; variant: string; alive: boolean };

export type Room3D = {
  id: string;
  themeId: string;
  kind: "entry" | "corridor" | "event" | "boss" | "vault";
  /** The room's exits, one doorway each; while choosing, the votes light the doorways. */
  exits?: { id: string; label: string; destination: string }[];
  exitsOpen?: boolean;
  exitVotes?: Record<string, number>;
  myExit?: string;
};

/**
 * A skill's signature (ADR 0046), announced when the round is planned: a hit on an enemy lands at `at`
 * (performance.now() ms), so a meteor or an arrow can leave early and arrive with the damage; a cast on the party
 * (a shield, a heal) happens at `at`.
 */
export type SkillCue = {
  skill: string;
  rank: number;
  at: number;
  actorId?: string;
  /** The enemy hit, and the one hit before it by the same skill (chain lightning jumps from it). */
  enemyId?: string;
  previousEnemyId?: string;
  /** The ally a cast is aimed at. */
  playerId?: string;
  critical?: boolean;
};

export type Fx3D = { kind: FxKind; el: Element; x: number; y: number; x2?: number; y2?: number; dur: number; p: number };

export class SceneBridge {
  view: "player" | "cast" = "player";
  room: Room3D = { id: "", themeId: "catacombs", kind: "corridor" };
  enemies = new Map<string, Enemy3D>();
  heroes: Hero3D[] = [];
  fxQueue: Fx3D[] = [];
  skillQueue: SkillCue[] = [];
  /** The first-person player, so their own skills leave from their hand. */
  selfId = "";
  shakes: number[] = [];
  reduced = false;
  /** The scene's SVG overlay, which the 3D camera's zoom is mirrored onto so nameplates stay on the bodies. */
  overlay: SVGSVGElement | null = null;
  /** Sprite ids the 3D world can draw; others keep their 2D sprite. */
  supports: (spriteId: string | undefined) => boolean = () => false;
  private readyFlag = false;
  private listeners = new Set<() => void>();
  private orderCounter = 0;

  get ready() { return this.readyFlag; }
  setReady(value: boolean) {
    if (this.readyFlag === value) return;
    this.readyFlag = value;
    for (const l of this.listeners) l();
  }
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  getReady = () => this.readyFlag;

  upsertEnemy(id: string, patch: Partial<Enemy3D>) {
    const current = this.enemies.get(id);
    if (current) Object.assign(current, patch);
    else this.enemies.set(id, { id, x: 550, floorY: 452, scale: 5, bboxHeight: 48, clip: null, alive: true, hitAt: 0, telegraph: "none", lesser: false, order: this.orderCounter++, ...patch });
  }
  removeEnemy(id: string) { this.enemies.delete(id); }
  fx(item: Fx3D) { if (this.readyFlag) this.fxQueue.push(item); }
  skill(item: SkillCue) { if (this.readyFlag) this.skillQueue.push(item); }
  shake(strength: number) { if (this.readyFlag) this.shakes.push(strength); }
}

export const SceneBridgeContext = createContext<SceneBridge | null>(null);

/** The scene's bridge while the 3D world is up and drawing; null in classic graphics or before it is ready. */
export function useLiveBridge(): SceneBridge | null {
  const bridge = useContext(SceneBridgeContext);
  const ready = useSyncExternalStore(bridge?.subscribe ?? noopSubscribe, bridge?.getReady ?? falseSnapshot, falseSnapshot);
  return bridge && ready ? bridge : null;
}

const noopSubscribe = () => () => {};
const falseSnapshot = () => false;
