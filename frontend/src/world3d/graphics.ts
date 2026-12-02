// The player's graphics choice: the classic pixel-art scene (default) or the opt-in 3D scene (ADR 0044). Purely a
// presentation setting kept on this device - the server, the rules and balance never see it, and players in one
// party can each pick their own.
import { useEffect, useState } from "react";

export type GraphicsMode = "classic" | "3d";

const STORAGE_KEY = "hotb-graphics";
const EVENT = "hotb-graphics-change";

let support: boolean | null = null;
/** True if this browser can create a WebGL2 context. Checked once. */
export function supports3d(): boolean {
  if (support !== null) return support;
  try {
    const canvas = document.createElement("canvas");
    support = Boolean(canvas.getContext("webgl2"));
  } catch {
    support = false;
  }
  return support;
}

/** The chosen mode; `?graphics=3d` or `?graphics=classic` in the address overrides it for this visit. */
export function graphicsMode(): GraphicsMode {
  if (typeof window === "undefined") return "classic";
  const forced = new URLSearchParams(window.location.search).get("graphics");
  if (forced === "3d" || forced === "classic") return forced;
  try { return window.localStorage.getItem(STORAGE_KEY) === "3d" ? "3d" : "classic"; } catch { return "classic"; }
}

export function setGraphicsMode(mode: GraphicsMode) {
  try { window.localStorage.setItem(STORAGE_KEY, mode); } catch { /* The choice still applies for this visit. */ }
  window.dispatchEvent(new Event(EVENT));
}

/** The mode in effect: "3d" only if chosen and supported. Updates when the setting changes. */
export function useGraphicsMode(): [GraphicsMode, (mode: GraphicsMode) => void] {
  const [mode, setMode] = useState<GraphicsMode>(() => graphicsMode());
  useEffect(() => {
    const update = () => setMode(graphicsMode());
    window.addEventListener(EVENT, update);
    window.addEventListener("storage", update);
    return () => { window.removeEventListener(EVENT, update); window.removeEventListener("storage", update); };
  }, []);
  return [mode === "3d" && supports3d() ? "3d" : "classic", setGraphicsMode];
}
