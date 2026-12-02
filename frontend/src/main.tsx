import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { AudioPreview } from "./music/AudioPreview";
import { StoryPreview } from "./campaign/StoryPreview";
import "./styles.css";

// The 3D scene preview (ADR 0044) loads only when asked for.
const ScenePreview = React.lazy(() => import("./world3d/ScenePreview").then((m) => ({ default: m.ScenePreview })));

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    {new URLSearchParams(window.location.search).has("audio-preview") ? <AudioPreview /> : new URLSearchParams(window.location.search).has("story-preview") ? <StoryPreview /> : new URLSearchParams(window.location.search).has("scene-preview") ? <React.Suspense fallback={null}><ScenePreview /></React.Suspense> : <App />}
  </React.StrictMode>,
);
