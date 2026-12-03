import type { ApiCombatEvent } from "../api";
import type { TraitTag } from "./traits.ts";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Skill } from "../combatAbilities";
import { EnemyStage, type PartyImpact, type SelfCue } from "../monsters/EnemyStage";
import { useReducedMotion } from "../monsters/hooks";
import { ARMS_PALM, FirstPersonArms } from "./FirstPersonArms";
import type { StageEnemy } from "../monsters/types";
import { RoomBackdrop, ScenePropsLayer, type BackdropRef, type SceneProps } from "../scenes";
import { Icon, heroArt } from "../lobby";
import type { PartyMember } from "./party";
import { SceneBridge, SceneBridgeContext } from "../world3d/bridge";
import { useGraphicsMode } from "../world3d/graphics";
import { World3DCanvas } from "../world3d/World3DCanvas";
import { doorLabelPoint, doorLayout, type Exit3D } from "../world3d/doors";

/** intentMove names the telegraphed move; intentEffect is what it does ("5 DMG · HEALS 2"), empty when no move is ready. */
export type SceneEnemy = StageEnemy & { intentMove: string; intentEffect: string; intentTarget: string; interruptible: boolean; traits: TraitTag[] };

/**
 * The framed viewport: the room with its enemies, and the enemies' intents in a single row over the floor at the
 * bottom of the drawing. Nameplates sit above the enemies' heads, so the intents can never cover a name or a health
 * bar however tall the enemy (#138), and as an overlay they never change the size of the room. The first-person arms
 * are hidden until the player acts; while they are up, the intents dim.
 */
export function Scene({ view, roomId, roomName, backdrop, props, keeper, sales, enemies, events, party, target, onTarget, onPartyImpact, banner, skills, exits, exitsOpen, exitVotes, myExit }: {
  view: "player" | "cast"; roomId: string; roomName: string; backdrop: BackdropRef; props?: SceneProps; keeper?: string; sales?: number; enemies: SceneEnemy[]; events: ApiCombatEvent[]; party: PartyMember[];
  target: string; onTarget?: (id: string) => void; onPartyImpact: (impact: PartyImpact) => void; banner?: { text: string; tone: string };
  skills: ReadonlyMap<string, Skill>;
  /** The room's exits (one doorway each in the 3D scene), whether the party is choosing one, and the votes so far. */
  exits?: Exit3D[]; exitsOpen?: boolean; exitVotes?: Record<string, number>; myExit?: string;
}) {
  const living = enemies.filter(enemy => enemy.hp > 0);
  const player = party.find(member => member.isSelf);
  const reduced = useReducedMotion();
  const armsCue = useRef<((cue: SelfCue) => void) | null>(null);
  const [armsActive, setArmsActive] = useState(false);
  const art = useRef<SVGSVGElement>(null);
  // The opt-in 3D scene (ADR 0044): a WebGL room under this SVG. The SVG keeps the nameplates, intents, damage
  // numbers and click targets; the sprites, backdrop and effects it would have drawn go to the 3D world instead.
  const [graphics] = useGraphicsMode();
  const [failed3d, setFailed3d] = useState(false);
  const bridge = useMemo(() => (graphics === "3d" && !failed3d ? new SceneBridge() : null), [graphics, failed3d]);
  const live3d = useSyncExternalStore(bridge?.subscribe ?? noSubscribe, bridge?.getReady ?? notReady, notReady);
  if (bridge) {
    bridge.view = view;
    bridge.reduced = reduced;
    bridge.room = { id: roomId, themeId: backdrop.themeId || "catacombs", kind: backdrop.kind, exits, exitsOpen, exitVotes, myExit };
    bridge.overlay = art.current;
    bridge.selfId = player?.id ?? "";
    bridge.heroes = party.map(member => ({ id: member.id, classId: member.classId, tier: member.skin?.tier ?? 3, variant: member.skin?.variant ?? "heraldic", alive: member.alive }));
  }
  // A short, stepped screen shake for crunchy hits and blocks. Animated in place so nothing in the scene remounts.
  const onShake = useCallback((strength: number) => {
    if (bridge?.ready) { bridge.shake(strength); return; }
    const el = art.current;
    if (!el || strength <= 0 || reduced || typeof el.animate !== "function") return;
    const d = 4 + strength * 4;
    el.animate([{ transform: "translate(0,0)" }, { transform: `translate(${-d}px,${d / 2}px)` }, { transform: `translate(${d}px,${-d / 2}px)` }, { transform: `translate(${-d / 2}px,0)` }, { transform: "translate(0,0)" }], { duration: 120 + strength * 50, easing: "steps(4, end)" });
  }, [reduced, bridge]);
  // A step through a doorway (ADR 0039): the new room comes up out of the dark with a slight push-in, in a few
  // stepped frames, rather than cutting. Not on the first room shown, and not for players who ask for less motion.
  const shownRoom = useRef(roomId);
  useEffect(() => {
    if (bridge) bridge.overlay = art.current;
  });
  useLayoutEffect(() => {
    if (shownRoom.current === roomId) return;
    shownRoom.current = roomId;
    const el = art.current;
    if (!el || reduced || typeof el.animate !== "function") return;
    // In 3D the party walks to the door it chose and on into this room (ADR 0045); the 3D world fades the
    // overlay - nameplates and intents - back in as the walk ends. Hide it now so it never flashes up first.
    if (bridge?.ready) {
      el.style.opacity = "0";
      return;
    }
    el.animate([{ filter: "brightness(.15)", transform: "scale(1.04)" }, { filter: "brightness(1)", transform: "scale(1)" }], { duration: 320, easing: "steps(5, end)" });
  }, [roomId, reduced, bridge]);
  const self = useMemo(() => player ? { id: player.id, skills, palm: ARMS_PALM, onCue: (cue: SelfCue) => armsCue.current?.(cue) } : undefined, [player?.id, skills]);
  const sheet = "/art/first-person/" + (player?.classId ?? "bulwark") + "/t" + (player?.skin?.tier ?? 1) + "-" + (player?.skin?.variant ?? "heraldic") + ".png";
  return <div className={"rn-scene rn-scene-" + view + (live3d ? " rn-scene-3d-on" : "")}>
    <div className="rn-scene-stage">
      {bridge ? <World3DCanvas bridge={bridge} onFail={() => setFailed3d(true)} /> : null}
      <SceneBridgeContext.Provider value={bridge}>
      <svg ref={art} className={"rn-scene-art" + (bridge ? " rn-scene-art-over" : "")} viewBox="0 0 1100 620" role="img" aria-label={(view === "player" ? "First-person view of " : "Party view of ") + roomName}>
        {live3d ? null : <RoomBackdrop {...backdrop} view={view === "player" ? "first" : "cinema"} />}
        <ScenePropsLayer props={props} keeper={keeper} sales={sales} keeperX={view === "player" ? 550 : 290} />
        {view !== "player" && !live3d ? <g aria-hidden="true">{party.map((member, index) => {
          // The party as the spectator sees it: each hero's resting (or fallen) frame, at 3x, standing in a row.
          const x = 550 + (index - (party.length - 1) / 2) * 120;
          return <g key={member.id}>
            <ellipse cx={x} cy={437} rx="46" ry="10" fill="#05030a" opacity=".6" />
            <svg x={x - 96} y={254} width="192" height="192" viewBox={"0 " + (member.alive ? 0 : 320) + " 64 64"}>
              <image className="sprite-sheet" href={"/art/heroes/" + heroArt(member.classId, member.skin) + ".png"} width={member.classId ? 384 : 256} height={member.classId ? 384 : 64} />
            </svg>
          </g>;
        })}</g> : null}
        {live3d && exitsOpen && exits && exits.length > 0 ? <DoorLabels exits={exits} boss={backdrop.kind === "boss"} view={view} votes={exitVotes} mine={myExit} /> : null}
        <EnemyStage key={roomId} view={view} enemies={enemies} events={events} target={onTarget ? target : undefined} onTarget={onTarget} onPartyImpact={onPartyImpact} self={view === "player" ? self : undefined} />
        {view === "player" && player ? <FirstPersonArms sheet={sheet} classId={player.classId} cueRef={armsCue} onShake={onShake} onActive={setArmsActive} reduced={reduced} /> : null}
      </svg>
      </SceneBridgeContext.Provider>
      {/* Over the floor at the bottom of the drawing (see INTENT_BAND): never over a nameplate, never resizing the room. */}
      {living.length > 0 ? <ul className={"rn-threats" + (living.length >= 2 ? " rn-threats-multi" : "") + (armsActive ? " rn-threats-dim" : "")} aria-label="Enemy intentions">{living.map(enemy => {
        const body = <><Icon id={enemy.interruptible ? "control" : "threat"} size={1} /><span><b>{enemy.name}</b><i><span className="rn-intent-move">{enemy.intentMove}{enemy.intentEffect ? " · " : ""}</span>{enemy.intentEffect}</i><small>{enemy.intentTarget}</small>{enemy.interruptible || enemy.traits.length > 0 ? <em className="rn-traits">{enemy.interruptible ? <span className="rn-trait rn-trait-interrupt" title="An interrupt skill cancels this move">⚡ INTERRUPT</span> : null}{enemy.traits.map(tag => <span key={tag.id} className={"rn-trait rn-trait-" + tag.tone} title={tag.rule}>{tag.label}</span>)}</em> : null}</span></>;
        return <li key={enemy.id}>{onTarget
          ? <button type="button" className={"rn-threat-chip" + (enemy.interruptible ? " rn-threat-chip-interrupt" : "") + (target === enemy.id ? " rn-threat-chip-on" : "")} onClick={() => onTarget(enemy.id)} aria-pressed={target === enemy.id}>{body}</button>
          : <div className={"rn-threat-chip" + (enemy.interruptible ? " rn-threat-chip-interrupt" : "")}>{body}</div>}</li>;
      })}</ul> : null}
      {banner ? <div key={banner.text} className={"rn-banner rn-banner-" + banner.tone} role="status">{banner.text}</div> : null}
    </div>
  </div>;
}

const noSubscribe = () => () => {};
const notReady = () => false;

/** In the 3D scene, each exit's name hangs over its doorway while the party chooses, with its votes. */
function DoorLabels({ exits, boss, view, votes, mine }: { exits: Exit3D[]; boss: boolean; view: "player" | "cast"; votes?: Record<string, number>; mine?: string }) {
  const doors = doorLayout(exits, boss);
  return <g className="rn-door-labels" pointerEvents="none">{exits.map((exit, index) => {
    const at = doorLabelPoint(doors[index], view), count = votes?.[exit.id] ?? 0, chosen = mine === exit.id;
    // Long names wrap onto two lines; with three doors the middle name sits higher so neighbours never collide.
    const lines = wrapLabel(exit.label, exits.length > 2 ? 14 : 20), lift = exits.length > 2 && index === 1 ? -34 : 0;
    return <g key={exit.id} transform={`translate(${at.x.toFixed(1)} ${(at.y + lift - (lines.length - 1) * 18).toFixed(1)})`}>
      {lines.map((line, i) => <text key={i} y={i * 18} textAnchor="middle" fontSize={exits.length > 2 ? 15 : 17} fontWeight="bold" letterSpacing="1" fill={chosen ? "#ffd27a" : "#f1e5d5"} stroke="#0b0d13" strokeWidth="5" paintOrder="stroke">{line}</text>)}
      {count > 0 ? <text y={(lines.length - 1) * 18 + 22} textAnchor="middle" fontSize="14" fill="#e9bd80" stroke="#0b0d13" strokeWidth="4" paintOrder="stroke">{"● ".repeat(count).trim()}</text> : null}
    </g>;
  })}</g>;
}

/** Splits a label at the space nearest its middle when it is longer than `max` characters. */
function wrapLabel(label: string, max: number): string[] {
  if (label.length <= max) return [label];
  const mid = label.length / 2;
  let best = -1;
  for (let i = 0; i < label.length; i++) if (label[i] === " " && (best < 0 || Math.abs(i - mid) < Math.abs(best - mid))) best = i;
  return best < 0 ? [label] : [label.slice(0, best), label.slice(best + 1)];
}
