// Doorways and the walk between rooms in the 3D scene (ADR 0045). Light and pure, so the 2D scene can place door
// labels over the 3D doorways and time its overlay to the walk without loading the renderer.
import { project, REST_CAMERA, type View } from "./camera.ts";

/** The room's back wall and front wall (z), and how tall a doorway is. */
export const BACK_WALL = -13;
export const FRONT_WALL = 7;

export type Exit3D = { id: string; label: string; destination: string };
export type Door = { id: string; x: number; width: number; height: number; stairs: boolean };

/** Exits that lead down a floor are drawn as a stair dropping into the dark. */
export const isStairs = (exit: Exit3D) => exit.destination.startsWith("@") || exit.id === "descend" || exit.id === "down";

/** One doorway per exit across the back wall: centred for one, spread for two or three, narrower when crowded. */
export function doorLayout(exits: Exit3D[], boss: boolean): Door[] {
  const n = Math.max(1, exits.length);
  const width = n === 1 ? (boss ? 2.4 : 1.6) : n === 2 ? 1.5 : 1.25;
  const height = n === 1 ? (boss ? 4.6 : 3.8) : 3.5;
  const spread = n === 1 ? 0 : n === 2 ? 3.4 : 4.4;
  const list = exits.length ? exits : [{ id: "", label: "", destination: "" }];
  return list.map((exit, i) => ({ id: exit.id, x: n === 1 ? 0 : -spread + (i * 2 * spread) / (n - 1), width, height, stairs: Boolean(exit.id) && isStairs(exit) }));
}

/** Where a door's sign sits on the 2D scene: above the arch, or inside the dark doorway if the arch is off screen. */
export function doorLabelPoint(door: Door, view: View): { x: number; y: number } {
  const above = project(REST_CAMERA[view], [door.x, door.height + 1.0, BACK_WALL + 0.3]);
  return above.y >= 40 ? above : project(REST_CAMERA[view], [door.x, door.height * 0.55, BACK_WALL]);
}

/** The walk between rooms: to the chosen door of the old room, then in through the new room's entrance. */
export const WALK = { exitMs: 750, enterMs: 1500, bossEnterMs: 2100, ambushAt: 0.72 };
