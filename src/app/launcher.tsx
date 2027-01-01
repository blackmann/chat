// The ⌘ K launcher (src/launcher), fed from the shell: the project's tabs,
// threads from every project, the command registry and the other projects.
import { useMemo, useRef, useSyncExternalStore } from "react";
import { threadsStore, useProjects, type ProjectView, type ThreadSummary } from "../ipc";
import { Launcher, type LauncherCommand, type LauncherTab, type LauncherThread } from "../launcher";
import { bindings, COMMANDS, run } from "./commands";
import { setChrome, useChrome } from "./chrome-state";
import { useCurrent } from "./current";
import { home } from "./env";
import { tabName } from "./names";
import { relative, tabGlyph } from "./tabs";
import * as ws from "./workspace";

/** Every project's threads, followed while the launcher is open. */
function useAllThreads(projects: ProjectView[], on: boolean): (ThreadSummary[] | null)[] {
  const ids = on ? projects.map((p) => p.id) : [];
  const key = ids.join(",");
  const subscribe = useMemo(
    () => (listener: () => void) => {
      const stops = ids.map((id) => threadsStore(id).subscribe(listener));
      return () => stops.forEach((s) => s());
    },
    [key],
  );
  const last = useRef<(ThreadSummary[] | null)[]>([]);
  return useSyncExternalStore(subscribe, () => {
    const now = ids.map((id) => threadsStore(id).get());
    if (now.length === last.current.length && now.every((x, i) => x === last.current[i])) return last.current;
    last.current = now;
    return now;
  });
}

export function ShellLauncher() {
  const { launcher } = useChrome();
  const { project, view, tab, roots, threads, thread } = useCurrent();
  const projects = useProjects();
  const lists = useAllThreads(projects, !!launcher);
  const ctx = { roots, threads, meta: thread?.meta ?? null, blocks: thread?.blocks ?? null, project: project?.id ?? null };

  const tabs: LauncherTab[] = (view?.tabs ?? [])
    .filter((t) => t.id !== tab?.id && t.kind.kind !== "chat")
    .map((t) => {
      const [name, detail] = tabName(t.kind, ctx);
      return { id: t.id, name, detail: detail || undefined, icon: tabGlyph(t.kind), file: t.kind.kind === "file" ? t.kind.path : undefined };
    });
  const several = projects.length > 1;
  const allThreads: LauncherThread[] = lists.flatMap((list, i) =>
    (list ?? [])
      .filter((t) => !t.blank && !t.hidden && t.id !== view?.thread)
      .map((t) => ({ id: t.id, project: projects[i].id, title: t.title, detail: several ? projects[i].name : undefined, icon: "message" as const, activeAt: t.active_at })),
  );
  const commands: LauncherCommand[] = COMMANDS.filter((c) => c.run || c.id === "find").map((c) => ({ id: c.id, title: c.title, keys: bindings(c.id === "find_in_thread" ? "find" : c.id), run: () => void run(c.id) }));

  if (!launcher) return null;
  return (
    <Launcher
      open
      onClose={() => setChrome({ launcher: null })}
      prefix={launcher.prefix}
      openKey={launcher.key}
      tabs={tabs}
      threads={allThreads}
      commands={commands}
      projects={projects.filter((p) => p.id !== project?.id).map((p) => ({ id: p.id, name: p.name }))}
      onTab={ws.activate}
      onThread={(p, id) => ws.goToThread(p, id)}
      onProject={(id) => ws.selectProject(id)}
      roots={roots}
      file={tab?.kind.kind === "file" ? tab.kind.path : null}
      relative={(p) => relative(p, roots, home)}
    />
  );
}
