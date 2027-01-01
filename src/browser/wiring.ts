// What ties the browser's pages to the rest of the window: annotations become
// chips in the showing thread's composer (and follow their pins), agents'
// pages get tabs, closed tabs close their pages, and canvases get Chat's look.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { composerBus } from "../chat/bus";
import { projectsStore, type Chip, type ProjectId, type ThreadId } from "../ipc";
import { toast } from "../ui";
import * as ws from "../app/workspace";
import { annotationChip, type Note } from "./chips";
import { page } from "./store";

/** Chips each page put in a thread's message, to clear its pins once they're gone from it. */
const sent = new Map<number, { thread: ThreadId; chips: Chip[] }>();
/** Pages this window has had a tab for: only those close with their tabs. */
const seen = new Set<number>();
/** Agents' pages for projects that haven't shown here yet, by project. */
const waiting = new Map<ProjectId, { id: number; show: boolean }[]>();

const rootOf = (project: ProjectId | null | undefined) => projectsStore.get().find((p) => p.id === project)?.path ?? null;

/** A new browser tab in the current project: `url` (typed, a port, a path), or a blank one. */
export async function openBrowser(url?: string | null, opts: ws.OpenOptions = {}): Promise<number | null> {
  const project = ws.store.get().project;
  try {
    const id = await invoke<number>("page_create", { project, url: url ?? null });
    seen.add(id);
    ws.openTab({ kind: "browser", id }, opts);
    return id;
  } catch (error) {
    toast({ title: "Couldn't open the page", detail: String(error), tone: "failed" });
    return null;
  }
}

/** Show a canvas by its folder (`chat://canvas/<folder>` links): the tab showing it, or a new one. */
export async function openCanvas(folder: string) {
  const project = ws.store.get().project;
  try {
    const target = await invoke<{ url: string; page: number | null }>("canvas_target", { project, folder });
    if (target.page != null) ws.openTab({ kind: "browser", id: target.page });
    else await openBrowser(target.url);
  } catch (error) {
    toast({ title: "Couldn't open the canvas", detail: String(error), tone: "failed" });
  }
}

/** Chat's look as CSS variables, resolved, for the canvas viewer (canvas_view.rs's theme_css). */
export function themeCss(): string {
  const names = ["background", "chrome", "panel", "border", "text", "muted", "quiet", "blue", "green", "amber", "red", "hover", "selected", "popover", "popover-border", "popover-hover"];
  const probe = document.createElement("div");
  probe.style.display = "none";
  document.body.append(probe);
  const rgb = (color: string) => (color.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map((n) => Math.round(Number(n)));
  const colors = names.map((name) => {
    probe.style.color = `var(--${name})`;
    return [name, rgb(getComputedStyle(probe).color)] as const;
  });
  probe.remove();
  const lines = colors.map(([name, c]) => `  --${name}: #${c.map((n) => n.toString(16).padStart(2, "0")).join("")};`);
  // Dark when the ground is: whichever way the app was told to look.
  const [r = 255, g = 255, b = 255] = colors[0][1];
  const dark = 0.299 * r + 0.587 * g + 0.114 * b < 128;
  const root = getComputedStyle(document.documentElement);
  const first = (family: string) => (family.split(",")[0] ?? "").trim().replace(/["']/g, "");
  const ui = first(root.getPropertyValue("--ui-font")) || "system-ui";
  const mono = first(root.getPropertyValue("--mono-font")) || "Menlo";
  const size = root.getPropertyValue("--ui-size").trim() || "13px";
  return `:root {\n  color-scheme: ${dark ? "dark" : "light"};\n${lines.join("\n")}\n  --ui-font: "${ui}";\n  --mono-font: "${mono}";\n  --ui-size: ${size};\n}\n`;
}

function sendTheme() {
  invoke("browser_theme", { css: themeCss() }).catch(() => {});
}

/** Once per window, as the app mounts. */
export function startBrowser(): () => void {
  const stops: (() => void)[] = [];
  let stopped = false;
  // A listener that comes up after the stop goes at once (effects run twice in development).
  const later = (p: Promise<() => void>) => p.then((f) => (stopped ? f() : stops.push(f))).catch(() => {});

  later(
    listen<{ page: number; note: Note }>("browser_annotated", ({ payload }) => {
      const thread = ws.currentThread();
      if (thread == null) return;
      const chip = annotationChip(payload.note, rootOf(page(payload.page)?.project ?? ws.store.get().project));
      composerBus.insertChip(thread, chip);
      if (payload.note.annotation.send) {
        composerBus.submit(thread);
        return;
      }
      const kept = sent.get(payload.page);
      sent.set(payload.page, { thread, chips: kept && kept.thread === thread ? [...kept.chips, chip] : [chip] });
    }),
  );
  later(
    listen<{ page: number; old: Note; new: Note | null }>("browser_reannotated", ({ payload }) => {
      const kept = sent.get(payload.page);
      if (!kept) return;
      const root = rootOf(page(payload.page)?.project ?? ws.store.get().project);
      const was = annotationChip(payload.old, root);
      const now = payload.new ? annotationChip(payload.new, root) : null;
      composerBus.replaceChip(kept.thread, was, now);
      kept.chips = kept.chips.flatMap((c) => (c.sent === was.sent ? (now ? [now] : []) : [c]));
    }),
  );

  // An agent opened a page: its tab goes with its project, shown if that thread shows.
  const addTab = (project: ProjectId, id: number, show: boolean) => {
    seen.add(id);
    if (!ws.openTabIn(project, { kind: "browser", id }, { show })) waiting.set(project, [...(waiting.get(project) ?? []), { id, show: false }]);
  };
  later(listen<{ page: number; project: ProjectId; show: boolean }>("browser_tab", ({ payload }) => addTab(payload.project, payload.page, payload.show)));

  // Tabs closed close their pages; a project showing for the first time gets its agents' pages.
  stops.push(
    ws.store.subscribe(() => {
      const views = ws.store.get().views;
      for (const [project, pending] of waiting) {
        if (!views[project]) continue;
        waiting.delete(project);
        for (const p of pending) addTab(project, p.id, p.show);
      }
      const open = new Set<number>();
      for (const v of Object.values(views)) for (const t of v.tabs) if (t.kind.kind === "browser") open.add(t.kind.id);
      for (const id of [...seen]) {
        if (open.has(id) || [...waiting.values()].some((w) => w.some((p) => p.id === id))) continue;
        seen.delete(id);
        sent.delete(id);
        invoke("page_close", { id }).catch(() => {});
      }
    }),
  );

  // Once a page's chips are all gone from the message (sent, cleared, deleted), its pins go too.
  const reconcile = () => {
    for (const [id, kept] of sent) {
      const draft = composerBus.draft(kept.thread);
      if (kept.chips.some((c) => draft.chips.some((d) => d.sent === c.sent))) continue;
      sent.delete(id);
      invoke("page_clear_notes", { id }).catch(() => {});
    }
  };
  const watched = new Map<ThreadId, () => void>();
  const watchDrafts = window.setInterval(() => {
    for (const kept of sent.values()) if (!watched.has(kept.thread)) watched.set(kept.thread, composerBus.subscribe(kept.thread, reconcile));
  }, 500);
  stops.push(() => {
    window.clearInterval(watchDrafts);
    for (const stop of watched.values()) stop();
  });

  // Tabs aren't kept across a restart of the interface: pages it left behind go.
  invoke("page_forget_window").catch(() => {});

  // Canvases look like the app, light or dark as it is.
  sendTheme();
  const look = new MutationObserver(sendTheme);
  look.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "style", "class"] });
  const scheme = matchMedia("(prefers-color-scheme: dark)");
  scheme.addEventListener("change", sendTheme);
  stops.push(() => {
    look.disconnect();
    scheme.removeEventListener("change", sendTheme);
  });

  return () => {
    stopped = true;
    stops.forEach((s) => s());
  };
}
