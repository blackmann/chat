import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import "./theme.css";

// The design system's gallery, at #gallery; loaded only there.
const Gallery = lazy(() => import("./ui/gallery").then((m) => ({ default: m.Gallery })));
// The Markdown renderer's demo, at #markdown.
const MarkdownDemo = lazy(() => import("./markdown/demo").then((m) => ({ default: m.MarkdownDemo })));
// The code editor's demo, at #editor.
const EditorDemo = lazy(() => import("./editor/demo").then((m) => ({ default: m.EditorDemo })));
// The git views, at #git: the real backend with ?folder=, or mocked in a browser.
const GitDemo = lazy(() => import("./git/demo").then(async (m) => (await m.ready, { default: m.GitDemo })));
// The composer's demo, at #composer (and #composer:mention, #composer:command).
const ComposerDemo = lazy(() => import("./composer/demo").then((m) => ({ default: m.ComposerDemo })));
// The chat on the real backend, at #chat (and #chat:<scene> for a recorded thread).
const ChatDemo = lazy(() => import("./chat/demo").then((m) => ({ default: m.ChatDemo })));

// The settings window (?window=settings), and the demos of it, the usage
// dashboard, the usage widget and missions, at #prefs, #dashboard, #usage, #missions.
const Preferences = lazy(() => import("./prefs/preferences").then((m) => ({ default: m.Preferences })));
const FeaturesDemo = lazy(() => import("./dashboard/demo").then(async (m) => (await m.ready, { default: m.FeaturesDemo })));
const FEATURE = /^#(prefs|dashboard|usage|missions)$/.exec(location.hash)?.[1] as "prefs" | "dashboard" | "usage" | "missions" | undefined;

// The app itself: the workspace, or a detached window (src/app).
const App = lazy(() => import("./app/app").then((m) => ({ default: m.App })));

/** What broke, rather than a blank window. */
class Crashed extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    const e = this.state.error;
    return e ? <pre style={{ padding: 24, whiteSpace: "pre-wrap", font: "12px var(--mono-font)" }}>{String(e.stack || e)}</pre> : this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    {location.hash === "#gallery" ? (
      <Suspense>
        <Gallery />
      </Suspense>
    ) : location.hash === "#markdown" ? (
      <Suspense>
        <MarkdownDemo />
      </Suspense>
    ) : location.hash === "#editor" ? (
      <Suspense>
        <EditorDemo />
      </Suspense>
    ) : location.hash === "#git" ? (
      <Suspense>
        <GitDemo />
      </Suspense>
    ) : location.hash.startsWith("#chat") || String(import.meta.env.VITE_HARNESS ?? "").startsWith("chat") ? (
      <Suspense>
        <ChatDemo />
      </Suspense>
    ) : FEATURE ? (
      <Suspense>
        <FeaturesDemo which={FEATURE} />
      </Suspense>
    ) : new URLSearchParams(location.search).get("window") === "settings" ? (
      <Crashed>
        <Suspense>
          <Preferences />
        </Suspense>
      </Crashed>
    ) : location.hash.startsWith("#composer") ? (
      <Suspense>
        <ComposerDemo />
      </Suspense>
    ) : (
      <Crashed>
        <Suspense>
          <App />
        </Suspense>
      </Crashed>
    )}
  </React.StrictMode>,
);
