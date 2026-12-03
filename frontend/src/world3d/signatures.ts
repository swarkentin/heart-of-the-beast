// Every adventurer skill's look in the 3D scene (ADR 0046). A skill maps to a *signature* - a meteor, a fireball, a
// volley of arrows, a slash, a dome of light - drawn in its own palette, and every signature grows with the skill's
// rank: bigger and brighter at II and IV, an extra layer at III, and a finishing flourish at V. Pure data, so the
// combat stage can ask how early a projectile has to leave to land on its hit, and tests can check every skill.
import { ELEMENT_COLORS, type Element } from "../fx/elements.ts";

export type SignatureKind =
  | "meteor" | "fireball" | "arcane" | "lightning" | "frost" | "flame" | "poison" | "holy"
  | "arrow" | "volley" | "slash" | "twin" | "cleave" | "smash" | "thrust" | "bash" | "knives" | "claws" | "stampede" | "quake"
  | "shout" | "shield" | "dome" | "heal" | "empower" | "timewarp" | "mark" | "sigil" | "smoke" | "resurrect";

export type PaletteName = Element | "holy" | "nature" | "blood" | "gold" | "shadow" | "steel";
export type Rgb = [number, number, number];
export type Palette = { core: Rgb; mid: Rgb; edge: Rgb; dark: Rgb };

/** Where a signature happens: on the enemy hit, on the actor, or around the party. */
export type Scope = "target" | "self" | "party" | "ally";

export type Signature = { kind: SignatureKind; palette: PaletteName; scope: Scope; /** A bigger version of the kind (assassinate, deep freeze, colossal wrath). */ big?: boolean };

const hex = (h: string): Rgb => [parseInt(h.slice(1, 3), 16) / 255, parseInt(h.slice(3, 5), 16) / 255, parseInt(h.slice(5, 7), 16) / 255];
const pal = (core: string, mid: string, edge: string, dark: string): Palette => ({ core: hex(core), mid: hex(mid), edge: hex(edge), dark: hex(dark) });

const EXTRA: Record<Exclude<PaletteName, Element>, Palette> = {
  holy: pal("#fffbe6", "#ffe08a", "#f2b33d", "#8a5a12"),
  nature: pal("#f4ffd8", "#a8f07a", "#4cbf5a", "#1d5a2a"),
  blood: pal("#ffd6d6", "#ff6a5a", "#c4202a", "#5a0a10"),
  gold: pal("#fffbe0", "#ffd970", "#e0a030", "#6a4510"),
  shadow: pal("#efe8ff", "#a99ad8", "#5a4b90", "#16112a"),
  // Weapons: a cold, bright steel that reads against bone-white and pale foes alike.
  steel: pal("#ffffff", "#cfe8ff", "#6fb4ff", "#1d3f6a"),
};

export function palette(name: PaletteName): Palette {
  if (name in EXTRA) return EXTRA[name as keyof typeof EXTRA];
  const c = ELEMENT_COLORS[name as Element] ?? ELEMENT_COLORS.physical;
  return pal(c.core, c.mid, c.edge, c.dark);
}

const S = (kind: SignatureKind, p: PaletteName, scope: Scope = "target", big = false): Signature => ({ kind, palette: p, scope, big });

/** The signature of every skill, by id. */
export const SIGNATURES: Record<string, Signature> = {
  "skill.defend": S("shield", "physical", "self"),
  "skill.strike": S("slash", "steel"),
  "bulwark.mace-strike": S("smash", "steel"),
  "bulwark.shield-wall": S("shield", "gold", "self"),
  "bulwark.challenge": S("shout", "gold", "self"),
  "bulwark.shield-bash": S("bash", "gold"),
  "bulwark.intervene": S("shield", "gold", "ally"),
  "bulwark.rallying-banner": S("empower", "gold", "party"),
  "bulwark.spiked-bulwark": S("shield", "physical", "self"),
  "bulwark.shield-slam": S("bash", "gold", "target", true),
  "bulwark.last-stand": S("shield", "holy", "self", true),
  "bulwark.unbroken-citadel": S("dome", "gold", "party", true),
  "juggernaut.hammer-swing": S("smash", "steel"),
  "juggernaut.reckoning": S("smash", "fire"),
  "juggernaut.brutal-sweep": S("cleave", "steel"),
  "juggernaut.blood-frenzy": S("slash", "blood"),
  "juggernaut.intimidating-roar": S("shout", "fire", "self"),
  "juggernaut.headbutt": S("bash", "steel"),
  "juggernaut.unstoppable": S("empower", "fire", "self"),
  "juggernaut.earthshaker": S("quake", "physical"),
  "juggernaut.rampage": S("smash", "blood"),
  "juggernaut.colossal-wrath": S("smash", "fire", "target", true),
  "spellguard.rune-cut": S("slash", "arcane"),
  "spellguard.runic-ward": S("shield", "arcane", "self"),
  "spellguard.spell-break": S("sigil", "arcane"),
  "spellguard.aegis-link": S("shield", "arcane", "ally"),
  "spellguard.arcane-rebuke": S("arcane", "arcane"),
  "spellguard.sigil-of-binding": S("sigil", "arcane", "target", true),
  "spellguard.mirror-ward": S("dome", "frost", "party"),
  "spellguard.nullfield": S("sigil", "spectral"),
  "spellguard.runeblade-storm": S("knives", "arcane", "target", true),
  "spellguard.starforged-aegis": S("dome", "holy", "party", true),
  "assassin.twin-slash": S("twin", "steel"),
  "assassin.exploit-weakness": S("thrust", "steel"),
  "assassin.smoke-step": S("smoke", "shadow", "self"),
  "assassin.throat-jab": S("thrust", "steel"),
  "assassin.rupture": S("slash", "blood"),
  "assassin.fan-of-knives": S("knives", "steel"),
  "assassin.ambush": S("thrust", "shadow"),
  "assassin.mark-for-death": S("mark", "blood"),
  "assassin.death-blossom": S("knives", "blood", "target", true),
  "assassin.assassinate": S("thrust", "shadow", "target", true),
  "arcanist.arcane-bolt": S("arcane", "arcane"),
  "arcanist.fireball": S("fireball", "fire"),
  "arcanist.frost-surge": S("frost", "frost"),
  "arcanist.ignite": S("flame", "fire"),
  "arcanist.chain-lightning": S("lightning", "shock"),
  "arcanist.mana-shield": S("shield", "arcane", "self"),
  "arcanist.deep-freeze": S("frost", "frost", "target", true),
  "arcanist.empowerment": S("empower", "arcane", "ally"),
  "arcanist.meteor": S("meteor", "fire", "target", true),
  "arcanist.time-warp": S("timewarp", "arcane", "party"),
  "ranger.quick-shot": S("arrow", "steel"),
  "ranger.pinning-shot": S("arrow", "frost"),
  "ranger.aimed-shot": S("arrow", "gold", "target", true),
  "ranger.volley": S("volley", "steel"),
  "ranger.hunters-mark": S("mark", "nature"),
  "ranger.barbed-arrow": S("arrow", "blood"),
  "ranger.concussive-shot": S("arrow", "shock"),
  "ranger.camouflage": S("smoke", "nature", "self"),
  "ranger.arrow-storm": S("volley", "gold", "target", true),
  "ranger.heartseeker": S("arrow", "blood", "target", true),
  "cleric.smite": S("holy", "holy"),
  "cleric.renewal": S("heal", "holy", "ally"),
  "cleric.sanctuary": S("shield", "holy", "ally"),
  "cleric.prayer-of-mending": S("heal", "holy", "party"),
  "cleric.rejuvenate": S("heal", "nature", "ally"),
  "cleric.holy-fire": S("holy", "fire"),
  "cleric.silence": S("sigil", "holy"),
  "cleric.divine-aegis": S("dome", "holy", "party"),
  "cleric.purifying-light": S("holy", "holy", "target", true),
  "cleric.resurrection": S("resurrect", "holy", "ally", true),
  "tactician.rapier-thrust": S("thrust", "steel"),
  "tactician.commanding-strike": S("thrust", "gold"),
  "tactician.countermand": S("sigil", "gold"),
  "tactician.rally": S("empower", "gold", "party"),
  "tactician.coordinated-assault": S("mark", "gold"),
  "tactician.disarm": S("bash", "steel"),
  "tactician.war-horn": S("shout", "gold", "party"),
  "tactician.battle-plan": S("timewarp", "gold", "party"),
  "tactician.exploit-the-gap": S("mark", "gold"),
  "tactician.checkmate": S("thrust", "gold", "target", true),
  "beastcaller.maul": S("claws", "nature"),
  "beastcaller.pounce": S("claws", "nature"),
  "beastcaller.bristle-guard": S("shield", "nature", "ally"),
  "beastcaller.rending-claws": S("claws", "blood"),
  "beastcaller.pack-howl": S("shout", "nature", "self"),
  "beastcaller.mending-spores": S("heal", "nature", "ally"),
  "beastcaller.stampede": S("stampede", "nature"),
  "beastcaller.hamstring": S("claws", "nature"),
  "beastcaller.alpha-strike": S("claws", "nature", "target", true),
  "beastcaller.spirit-of-the-wild": S("dome", "nature", "party", true),
};

/** A skill's signature: from the table, else guessed from its name, so a new skill still gets a fitting look. */
export function signatureFor(skillId: string | undefined, element?: Element): Signature {
  if (skillId && SIGNATURES[skillId]) return SIGNATURES[skillId];
  const name = (skillId ?? "").split(".")[1] ?? "";
  const p: PaletteName = element ?? "physical";
  if (/meteor|comet|star/.test(name)) return S("meteor", "fire");
  if (/fire|flame|burn|ignite/.test(name)) return S("fireball", "fire");
  if (/frost|ice|freeze/.test(name)) return S("frost", "frost");
  if (/lightning|shock|storm/.test(name)) return S("lightning", "shock");
  if (/shot|arrow/.test(name)) return S("arrow", p);
  if (/heal|mend|renew/.test(name)) return S("heal", "holy", "ally");
  if (/ward|shield|aegis|guard/.test(name)) return S("shield", p === "physical" ? "gold" : p, "self");
  if (/slash|cut|claw/.test(name)) return S("slash", p);
  return element && element !== "physical" ? S("arcane", element) : S("smash", "steel");
}

/** How long before its hit a signature has to start, so a falling meteor or a flying arrow lands as the damage does. */
export function anticipationMs(sig: Signature, rank: number): number {
  const r = Math.max(1, Math.min(5, rank));
  switch (sig.kind) {
    case "meteor": return 900 + r * 40;
    case "volley": return 520;
    case "fireball": return 380;
    case "arcane": return 300;
    case "knives": return 260;
    case "arrow": return 200;
    case "holy": return 240;
    case "smash": case "quake": return 220;
    case "frost": case "stampede": return 160;
    default: return 90;
  }
}

/** Whether a signature is cast on the party (shown when the move is made) rather than landing on an enemy. */
export const isPartySignature = (sig: Signature) => sig.scope !== "target";

/** How a signature sounds: the cast (as it leaves) and the impact, both layered up by rank (music/skillSounds.ts). */
export type SoundKind = "fire" | "boom" | "arcane" | "zap" | "ice" | "holy" | "bow" | "blade" | "heavy" | "pierce" | "bash" | "beast" | "quake" | "shout" | "ward" | "heal" | "buff" | "time" | "mark" | "smoke" | "rise";

export const SOUND_OF: Record<SignatureKind, SoundKind> = {
  meteor: "boom", fireball: "fire", arcane: "arcane", lightning: "zap", frost: "ice", flame: "fire", poison: "smoke", holy: "holy",
  arrow: "bow", volley: "bow", slash: "blade", twin: "blade", cleave: "blade", smash: "heavy", thrust: "pierce", bash: "bash", knives: "blade",
  claws: "beast", stampede: "quake", quake: "quake", shout: "shout", shield: "ward", dome: "ward", heal: "heal", empower: "buff",
  timewarp: "time", mark: "mark", sigil: "mark", smoke: "smoke", resurrect: "rise",
};
