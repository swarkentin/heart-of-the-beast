import { useEffect, useRef } from "react";
import type { SceneBridge } from "./bridge";
import "./world3d.css";

/**
 * The opt-in 3D scene (ADR 0044): a canvas under the scene's SVG. The renderer and the rigs load only when this
 * mounts, so classic-graphics players never download them. If WebGL fails or the context is lost, `onFail` puts the
 * scene back on the pixel-art drawing.
 */
export function World3DCanvas({ bridge, onFail }: { bridge: SceneBridge; onFail: () => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const failRef = useRef(onFail);
  failRef.current = onFail;
  useEffect(() => {
    let alive = true;
    let stop: (() => void) | null = null;
    const fail = (error: unknown) => { console.warn("3D scene unavailable, using the classic scene", error); bridge.setReady(false); if (alive) failRef.current(); };
    import("./world").then(({ World }) => {
      const canvas = ref.current;
      if (!alive || !canvas) return;
      let world: InstanceType<typeof World>;
      try { world = new World(canvas, bridge); } catch (error) { fail(error); return; }
      const size = () => { const r = canvas.getBoundingClientRect(); world.resize(r.width, r.height); };
      size();
      const observer = new ResizeObserver(size);
      observer.observe(canvas);
      const lost = (event: Event) => { event.preventDefault(); world.stop(); fail("context lost"); };
      canvas.addEventListener("webglcontextlost", lost);
      world.start();
      stop = () => { world.stop(); observer.disconnect(); canvas.removeEventListener("webglcontextlost", lost); };
    }).catch(fail);
    return () => { alive = false; stop?.(); bridge.setReady(false); };
  }, [bridge]);
  return <canvas ref={ref} className="rn-scene-3d" aria-hidden="true" />;
}
