// Developer and play-test page for the opt-in 3D scene (ADR 0044): open the app with ?scene-preview to see any
// theme's room and monsters in the real run-screen Scene, switch between classic and 3D, and fire attacks, party-wide
// moves, interrupts and defeats through the real combat choreography - without a server or a run.
import { useMemo, useRef, useState, type CSSProperties } from "react";
import type { ApiCombatEvent } from "../api";
import { Scene, type SceneEnemy } from "../run/Scene";
import type { PartyMember } from "../run/party";
import { enemyX } from "../monsters/layout";
import type { BackdropKind } from "../scenes/backdrop";
import { useGraphicsMode } from "./graphics";
import { themeDef } from "./catalog";
import { themes } from "../../../scripts/pixel-art/themes/index.mjs";
import { isPartySignature, SIGNATURES } from "./signatures";
import "../styles.css";
import "../lobby.css";
import "../run/run.css";

const KINDS: BackdropKind[] = ["entry", "corridor", "event", "boss", "vault"];
const PARTY_CLASSES: [string, number, string][] = [["bulwark", 4, "heraldic"], ["arcanist", 6, "voidstar"], ["ranger", 3, "ember"]];

function member(id: string, classId: string, tier: number, variant: string, isSelf: boolean, alive = true): PartyMember {
  return {
    id, position: 1, isSelf, classId, skin: { tier, variant } as PartyMember["skin"], className: classId, level: 5, health: alive ? 30 : 0, maxHealth: 30, alive, online: true, healingHerbs: 0,
    power: 3, focus: 3, agility: 3, xpPercent: 0, xpLabel: "", pose: "idle" as PartyMember["pose"], overlays: [], statuses: [], threats: [], round: "none", autoDefended: false,
  };
}

export function ScenePreview() {
  const [graphics, setGraphics] = useGraphicsMode();
  const [themeId, setThemeId] = useState("catacombs");
  const [kind, setKind] = useState<BackdropKind>("corridor");
  const [view, setView] = useState<"player" | "cast">("player");
  const [count, setCount] = useState(3);
  const [boss, setBoss] = useState(false);
  const [roomId, setRoomId] = useState("preview-1");
  const [exitCount, setExitCount] = useState(2);
  const [exitsOpen, setExitsOpen] = useState(false);
  const [votes, setVotes] = useState<Record<string, number>>({});
  const [myExit, setMyExit] = useState<string | undefined>();
  const [ambush, setAmbush] = useState(false);
  const [skill, setSkill] = useState("arcanist.meteor");
  const [rank, setRank] = useState(1);
  const [allEnemies, setAllEnemies] = useState(true);
  const [events, setEvents] = useState<ApiCombatEvent[]>([]);
  const [hp, setHp] = useState<Record<string, number>>({});
  const [target, setTarget] = useState("e0");
  const round = useRef(1);

  const theme = themeDef(themeId);
  const enemies: SceneEnemy[] = useMemo(() => {
    const pool = theme.creatures.filter((c) => (boss ? c.tier === "boss" : c.tier !== "boss"));
    const n = boss ? 1 : count;
    return Array.from({ length: n }, (_, i) => {
      const cr = pool[i % pool.length], id = "e" + i, max = 40;
      const label = i % 2 ? cr.specialName ?? "Special" : cr.attackName ?? "Attack";
      return {
        id, name: cr.name + (pool.length < n && i >= pool.length ? " II" : ""), hp: hp[id] ?? max, maxHp: max, x: enemyX("player", n, i), sprite: `${themeId}/${cr.id}`,
        rawIntent: (hp[id] ?? max) > 0 ? { kind: "attack", label, damage: 4, interruptible: i === 1 } : undefined,
        intentMove: label, intentEffect: "4 DMG", intentTarget: "Adventurer", interruptible: i === 1, traits: [], modifier: ambush ? "ambush" as const : undefined,
      };
    });
  }, [theme, themeId, boss, count, hp, ambush]);
  const names = ["The Gallery of Bones", "The Drowned Crossing", "Stairs Down"];
  const exits = Array.from({ length: exitCount }, (_, i) => ({ id: i === 2 ? "descend" : "path-" + (i + 1), label: names[i], destination: i === 2 ? "@descend-" + roomId : `${roomId}>${i}` }));

  const party = useMemo(() => PARTY_CLASSES.map(([classId, tier, variant], i) => member("p" + i, classId, tier, variant, i === 0)), []);
  const push = (list: Omit<ApiCombatEvent, "round">[]) => { const r = ++round.current; setEvents(list.map((event) => ({ ...event, round: r }))); };
  const living = enemies.filter((e) => e.hp > 0);
  const hit = (id: string, amount: number, kindName = "player_attack") => {
    const enemy = enemies.find((e) => e.id === id);
    if (!enemy || enemy.hp <= 0) return;
    setHp((all) => ({ ...all, [id]: Math.max(0, enemy.hp - amount) }));
    push([{ kind: kindName, message: `Adventurer hits ${enemy.name} for ${amount}.`, effect: "damage", targetType: "enemy", targetId: id, amount }]);
  };
  const enemyAttack = (all: boolean) => {
    const list: Omit<ApiCombatEvent, "round">[] = [];
    for (const enemy of living) {
      const targets = all ? party : [party[0]];
      for (const p of targets) list.push({ kind: "enemy_attack", message: `${enemy.name} uses ${enemy.intentMove} on Adventurer.`, effect: "damage", targetType: "player", targetId: p.id, amount: 4 });
    }
    push(list);
  };
  const reset = () => { setHp({}); setEvents([]); };
  /** Casts the chosen skill as the first-person player, at the chosen rank, through the real combat events. */
  const cast = () => {
    const sig = SIGNATURES[skill];
    if (sig && isPartySignature(sig)) {
      push([{ kind: "skill_guard", message: `Adventurer uses ${skill}.`, effect: "block", targetType: "player", targetId: "p0", amount: 3, actorId: "p0", skill, rank }]);
      return;
    }
    const targets = allEnemies ? living : living.filter((e) => e.id === target).slice(0, 1);
    setHp((all) => ({ ...all, ...Object.fromEntries(targets.map((e) => [e.id, Math.max(1, e.hp - 3)])) }));
    push(targets.map((e) => ({ kind: "skill_attack", message: `Adventurer hits ${e.name} for 3.`, effect: "damage", targetType: "enemy", targetId: e.id, amount: 3, actorId: "p0", skill, rank, critical: rank >= 5 })));
  };
  const go = (i: number) => { setRoomId(exits[i].destination); setVotes({}); setMyExit(undefined); setExitsOpen(false); reset(); };
  const vote = (id: string) => { setMyExit(id); setVotes((all) => ({ ...all, [id]: (all[id] ?? 0) + 1 })); };

  const bar: CSSProperties = { display: "flex", flexWrap: "wrap", gap: 6, alignItems: "center", padding: 8, background: "#11151d", color: "#f1e5d5", font: "14px monospace" };
  return <main style={{ display: "flex", flexDirection: "column", height: "100vh", background: "#000" }}>
    <div style={bar}>
      <b>SCENE PREVIEW</b>
      <button type="button" onClick={() => setGraphics(graphics === "3d" ? "classic" : "3d")}>graphics: {graphics}</button>
      <select value={themeId} onChange={(e) => { setThemeId(e.target.value); reset(); }}>{themes.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
      <select value={kind} onChange={(e) => setKind(e.target.value as BackdropKind)}>{KINDS.map((k) => <option key={k}>{k}</option>)}</select>
      <button type="button" onClick={() => setView(view === "player" ? "cast" : "player")}>view: {view}</button>
      <label>enemies <input type="number" min={1} max={6} value={count} onChange={(e) => { setCount(Number(e.target.value)); reset(); }} style={{ width: 40 }} /></label>
      <label><input type="checkbox" checked={boss} onChange={(e) => { setBoss(e.target.checked); reset(); }} /> boss</label>
      <button type="button" onClick={() => hit(target, 7)}>hit target</button>
      <button type="button" onClick={() => living.forEach((e) => hit(e.id, 5, "skill_attack"))}>hit all</button>
      <button type="button" onClick={() => enemyAttack(false)}>enemies attack</button>
      <button type="button" onClick={() => enemyAttack(true)}>party-wide</button>
      <button type="button" onClick={() => hit(target, 999)}>defeat target</button>
      <select value={skill} onChange={(e) => setSkill(e.target.value)}>{Object.keys(SIGNATURES).map((id) => <option key={id} value={id}>{id}</option>)}</select>
      <label>rank <input type="number" min={1} max={5} value={rank} onChange={(e) => setRank(Number(e.target.value))} style={{ width: 36 }} /></label>
      <label><input type="checkbox" checked={allEnemies} onChange={(e) => setAllEnemies(e.target.checked)} /> all foes</label>
      <button type="button" onClick={cast}>cast skill</button>
      <label><input type="checkbox" checked={ambush} onChange={(e) => setAmbush(e.target.checked)} /> ambush</label>
      <label>exits <input type="number" min={1} max={3} value={exitCount} onChange={(e) => setExitCount(Number(e.target.value))} style={{ width: 36 }} /></label>
      <button type="button" onClick={() => setExitsOpen(!exitsOpen)}>exits open: {exitsOpen ? "yes" : "no"}</button>
      {exits.map((exit, i) => <button type="button" key={exit.id} onClick={() => vote(exit.id)}>vote {i + 1}</button>)}
      {exits.map((exit, i) => <button type="button" key={exit.id + "go"} onClick={() => go(i)}>go {i + 1}</button>)}
      <button type="button" onClick={reset}>reset</button>
    </div>
    <div style={{ position: "relative", flex: 1 }}>
      <Scene view={view} roomId={roomId} roomName="Preview room" backdrop={{ themeId, kind }} enemies={enemies} events={events} party={party}
        target={target} onTarget={view === "player" ? setTarget : undefined} onPartyImpact={() => {}} skills={new Map()}
        exits={exits} exitsOpen={exitsOpen} exitVotes={votes} myExit={myExit} />
    </div>
  </main>;
}
