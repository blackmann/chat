// What resting on a project in the rail shows: its name and folders, how much
// went on in it over the last two weeks, and its latest commits.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Icon, overlayRoot, place, refreshCovers, splitPath, useCover } from "../ui";
import { ipc, type ProjectGlance, type ProjectView } from "../ipc";
import { plural } from "../dashboard/format";
import { conventional } from "../git/conventional";
import { home } from "./env";
import { tilde } from "./tabs";

const DAYS = 14;
/** How tall the busiest day's bar is, and a day with nothing in it. */
const TALL = 32;
const FLAT = 2;

/** How long the pointer rests on a project before its card shows, in ms. */
const REST = 500;
/** How long the card outlasts the pointer, to cross from one project to the next. */
const LINGER = 150;
/** How long the card waits for what it shows, before showing without it. */
const PATIENCE = 300;

interface Shown {
  project: number;
  anchor: HTMLElement;
  glance: ProjectGlance | "failed" | null;
}

/** One card for the whole rail: it opens beside the project rested on, and
 *  glides to the next one. Tiles say when the pointer comes and goes. */
export function useProjectCard(projects: ProjectView[]) {
  const [shown, setShown] = useState<Shown | null>(null);
  const open = useRef(false);
  const timer = useRef(0);
  // Each coming and going outdates what was being loaded before it.
  const latest = useRef(0);

  const hide = () => {
    window.clearTimeout(timer.current);
    latest.current++;
    open.current = false;
    setShown(null);
  };
  useEffect(
    () => () => {
      window.clearTimeout(timer.current);
      latest.current++;
    },
    [],
  );

  const show = async (project: number, anchor: HTMLElement) => {
    const turn = ++latest.current;
    const loading = ipc.projectGlance(project).catch(() => "failed" as const);
    const glance = await Promise.race([loading, new Promise<null>((done) => window.setTimeout(() => done(null), PATIENCE))]);
    if (turn !== latest.current) return;
    open.current = true;
    setShown({ project, anchor, glance });
    if (glance) return;
    const late = await loading;
    if (turn === latest.current) setShown({ project, anchor, glance: late });
  };

  const enter = (project: number, anchor: HTMLElement) => {
    window.clearTimeout(timer.current);
    if (open.current) show(project, anchor);
    else timer.current = window.setTimeout(() => show(project, anchor), REST);
  };
  const leave = () => {
    window.clearTimeout(timer.current);
    if (open.current) timer.current = window.setTimeout(hide, LINGER);
    else latest.current++;
  };

  const project = shown && projects.find((p) => p.id === shown.project);
  const card = shown && project && createPortal(<Floating anchor={shown.anchor} project={project} glance={shown.glance} />, overlayRoot());
  return { enter, leave, hide, card };
}

function Floating({ anchor, project, glance }: { anchor: HTMLElement; project: ProjectView; glance: Shown["glance"] }) {
  const box = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useCover(box);
  useLayoutEffect(() => {
    const fit = () => {
      if (!anchor.isConnected) return;
      const el = box.current!;
      // Sized for what's in it, as its own height may be on the way there.
      const size = { width: el.offsetWidth, height: inner.current!.offsetHeight + 2 };
      // Its top is level with the project's icon.
      const tile = anchor.getBoundingClientRect();
      const top = anchor.querySelector(".tile-picture, .face-tab")?.getBoundingClientRect().top ?? tile.top;
      const at = place(new DOMRect(tile.left, top, tile.width, tile.bottom - top), size, { side: "right", align: "start", gap: 6 });
      el.style.left = `${at.left}px`;
      el.style.transform = `translateY(${at.top}px)`;
      el.style.height = `${size.height}px`;
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(inner.current!);
    return () => observer.disconnect();
  }, [anchor]);
  // Only once it has a place does it glide to the next.
  useLayoutEffect(() => {
    box.current!.getBoundingClientRect();
    box.current!.dataset.placed = "";
  }, []);
  return (
    <div ref={box} className="project-tip" role="tooltip" onTransitionEnd={refreshCovers}>
      <div ref={inner}>
        <ProjectCard project={project} glance={glance} />
      </div>
    </div>
  );
}

function ProjectCard({ project: p, glance: read }: { project: ProjectView; glance: Shown["glance"] }) {
  const failed = read === "failed";
  const glance = failed ? null : read;
  const days = glance?.days ?? Array<number>(DAYS).fill(0);
  const most = Math.max(1, ...days);
  const turns = days.reduce((a, b) => a + b, 0);

  return (
    <div className="project-card">
      <div className="project-card-head">
        <span className="project-card-name">{p.name}</span>
        {p.unread_count > 0 && <span className="project-card-aside">{p.unread_count} unread</span>}
      </div>
      <div className="project-card-folders">
        {[p.path!, ...p.folders].map((folder) => {
          const [name, parent] = splitPath(tilde(folder, home));
          return (
            <div key={folder} className="project-card-folder">
              <Icon name="folder" size={12} />
              <span className="project-card-parent">{parent}/</span>
              <span className="project-card-leaf">{name}</span>
            </div>
          );
        })}
      </div>
      <div className="project-card-section">
        <div className="project-card-label">
          <span>Last {DAYS} days</span>
          <span>{glance ? plural(turns, "turn") : failed ? "Couldn't read" : ""}</span>
        </div>
        <div className="project-card-days">
          {days.map((n, i) => (
            <span key={i} data-none={n === 0 || undefined} style={{ height: n ? Math.max(4, (TALL * n) / most) : FLAT }} />
          ))}
        </div>
      </div>
      {glance && glance.commits.length > 0 && (
        <div className="project-card-section">
          <div className="project-card-label">Latest commits</div>
          {glance.commits.map((c) => (
            <div key={c.sha} className="project-card-commit">
              <Subject text={c.subject} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** A commit's subject, a conventional one's tag set apart. */
function Subject({ text }: { text: string }) {
  const tagged = conventional(text);
  return (
    <span className="project-card-subject">
      {tagged && (
        <span className="project-card-tag" data-tone={tagged.tone}>
          {tagged.tag}
        </span>
      )}
      {tagged ? tagged.rest : text}
    </span>
  );
}
