import React, { lazy, Suspense } from "react";
import ReactDOM from "react-dom/client";
import "./theme.css";

// The settings window (?window=settings).
const Preferences = lazy(() => import("./prefs/preferences").then((m) => ({ default: m.Preferences })));

/**
 * The demos, by the URL's hash, in dev builds only (a release build drops
 * them and their chunks): each part on its own, loaded only where asked for.
 */
function demo(): React.ReactNode {
  const hash = location.hash;
  // The design system's gallery.
  if (hash === "#gallery") return show(lazy(() => import("./ui/gallery").then((m) => ({ default: m.Gallery }))));
  // The Markdown renderer's demo.
  if (hash === "#markdown") return show(lazy(() => import("./markdown/demo").then((m) => ({ default: m.MarkdownDemo }))));
  // The code editor's demo.
  if (hash === "#editor") return show(lazy(() => import("./editor/demo").then((m) => ({ default: m.EditorDemo }))));
  // The git views: the real backend with ?folder=, or mocked in a browser.
  if (hash === "#git") return show(lazy(() => import("./git/demo").then(async (m) => (await m.ready, { default: m.GitDemo }))));
  // The chat on the real backend, at #chat (and #chat:<scene> for a recorded thread).
  if (hash.startsWith("#chat") || String(import.meta.env.VITE_HARNESS ?? "").startsWith("chat")) return show(lazy(() => import("./chat/demo").then((m) => ({ default: m.ChatDemo }))));
  // The settings window, the usage dashboard, the usage widget and missions.
  const feature = /^#(prefs|dashboard|usage|missions)$/.exec(hash)?.[1] as "prefs" | "dashboard" | "usage" | "missions" | undefined;
  if (feature) {
    const FeaturesDemo = lazy(() => import("./dashboard/demo").then(async (m) => (await m.ready, { default: m.FeaturesDemo })));
    return (
      <Suspense>
        <FeaturesDemo which={feature} />
      </Suspense>
    );
  }
  // The composer's demo, at #composer (and #composer:mention, #composer:command).
  if (hash.startsWith("#composer")) return show(lazy(() => import("./composer/demo").then((m) => ({ default: m.ComposerDemo }))));
  return null;
}

function show(Demo: React.ComponentType) {
  return (
    <Suspense>
      <Demo />
    </Suspense>
  );
}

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
    {(import.meta.env.DEV ? demo() : null) ??
      (new URLSearchParams(location.search).get("window") === "settings" ? (
        <Crashed>
          <Suspense>
            <Preferences />
          </Suspense>
        </Crashed>
      ) : (
        <Crashed>
          <Suspense>
            <App />
          </Suspense>
        </Crashed>
      ))}
  </React.StrictMode>,
);
