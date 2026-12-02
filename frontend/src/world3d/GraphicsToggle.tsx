import { supports3d, useGraphicsMode } from "./graphics";

/** Menu switch between the classic pixel-art scene and the 3D scene (beta). Hidden where WebGL2 is missing. */
export function GraphicsToggle() {
  const [mode, setMode] = useGraphicsMode();
  if (!supports3d()) return null;
  const on = mode === "3d";
  return <button type="button" className="px-button px-button-small px-graphics-toggle" aria-pressed={on}
    title="Show rooms, monsters and effects in 3D. Only how the game looks changes; rules and balance are the same."
    onClick={() => setMode(on ? "classic" : "3d")}>
    3D SCENE (BETA): {on ? "ON" : "OFF"}
  </button>;
}
