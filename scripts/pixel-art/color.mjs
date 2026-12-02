// Colour helpers shared by the pixel-art engine and the rigs. Kept apart from engine.mjs (which needs node:zlib)
// so the rigs can also run in the browser, where the opt-in 3D renderer draws them (ADR 0044).
export const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
export const mix = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
export const toHex = (c) => "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
