// What resting on a project in the rail shows: its name and folders, how much
// went on in it over the last two weeks, and its latest commits.
import { useEffect, useState } from "react";
import { Icon, splitPath } from "../ui";
import { ipc, type ProjectGlance, type ProjectView } from "../ipc";
import { ago } from "../editor/text";
import { plural } from "../dashboard/format";
import { home } from "./env";
import { tilde } from "./tabs";

const DAYS = 14;
/** How tall the busiest day's bar is, and a day with nothing in it. */
const TALL = 32;
const FLAT = 2;

export function ProjectCard({ project: p }: { project: ProjectView }) {
  const [glance, setGlance] = useState<ProjectGlance | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let gone = false;
    ipc.projectGlance(p.id).then(
      (g) => !gone && setGlance(g),
      () => !gone && setFailed(true),
    );
    return () => {
      gone = true;
    };
  }, [p.id]);

  const days = glance?.days ?? Array<number>(DAYS).fill(0);
  const most = Math.max(1, ...days);
  const turns = days.reduce((a, b) => a + b, 0);
  const now = Date.now() / 1000;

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
              <span className="project-card-subject">{c.subject}</span>
              <span className="project-card-aside">{ago(now - c.time)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
