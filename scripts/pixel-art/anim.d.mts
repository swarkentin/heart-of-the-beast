import type { Pose } from "./rig-types.mjs";
export const POSE0: Pose;
export function keyPose(keys: [number, Pose][], t: number): Pose;
export const MOVES: Record<string, [number, Pose][]>;
export function poseFor(anim: string, kind: string | null, i: number, n: number): Pose;
