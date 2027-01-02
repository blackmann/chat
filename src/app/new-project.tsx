// Adding a project (new_project.rs): a popover beside the rail's plus, with
// a name (the first folder's, until one is typed) and the folders it spans.
import { open as pickFiles } from "@tauri-apps/plugin-dialog";
import { useEffect, useRef, useState, type RefObject } from "react";
import { ipc } from "../ipc";
import { Button, Icon, Pill, Popover, TextInput } from "../ui";
import { setChrome, useChrome } from "./chrome-state";
import { home } from "./env";
import { folderName, tilde } from "./tabs";
import { focusComposer, selectProject } from "./workspace";

export function NewProject({ anchor }: { anchor: RefObject<HTMLElement | null> }) {
  const { newProject, newFolders } = useChrome();
  const [name, setName] = useState("");
  const input = useRef<HTMLInputElement>(null);
  // The system's folder picker takes the window's focus, which would close the
  // popover and lose what's picked: it stays open until the picker is done.
  const picking = useRef(false);
  const folders = newFolders;

  useEffect(() => {
    if (!newProject) return;
    setName("");
    setChrome({ newFolders: [] });
  }, [newProject]);

  const close = () => setChrome({ newProject: false, newFolders: [] });

  const add = (paths: string[]) => {
    const now = [...folders];
    for (const p of paths) if (!now.includes(p)) now.push(p);
    // Named after its first folder, unless a name is already typed.
    if (!folders.length && now.length && !name.trim()) setName(folderName(now[0]));
    setChrome({ newFolders: now });
    input.current?.focus();
  };

  const pick = async () => {
    if (picking.current) return;
    picking.current = true;
    const picked = await pickFiles({ directory: true, multiple: true, title: "Add folder" }).catch(() => null);
    picking.current = false;
    add(Array.isArray(picked) ? picked : picked ? [picked] : []);
  };

  const create = async () => {
    if (!folders.length) return;
    const typed = name.trim();
    const id = await ipc.addProject(folders, typed && typed !== folderName(folders[0]) ? typed : undefined).catch(() => null);
    close();
    if (id != null) {
      await selectProject(id);
      focusComposer();
    }
  };

  return (
    <Popover open={newProject} anchor={anchor.current} onClose={() => !picking.current && close()} side="right" align="start" gap={8} className="new-project">
      <div className="new-project-title">New project</div>
      <TextInput
        ref={input}
        autoFocus
        value={name}
        placeholder="Name"
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && create()}
        aria-label="Project name"
      />
      <div className="new-project-folders">
        <div className="new-project-label">Folders</div>
        {!folders.length && <div className="new-project-hint">Add a folder to start the project in</div>}
        {folders.map((folder, i) => (
          <div key={folder} className="new-project-folder">
            <Icon name="folder" size={14} className="muted" />
            <div className="new-project-folder-text">
              <div className="truncate">{folderName(folder)}</div>
              <div className="truncate new-project-path">{tilde(folder, home)}</div>
            </div>
            {i === 0 && folders.length > 1 && <Pill>main</Pill>}
            <Button variant="ghost" size="xs" icon="x" tooltip="Remove" onClick={() => setChrome({ newFolders: folders.filter((f) => f !== folder) })} />
          </div>
        ))}
      </div>
      <div className="new-project-actions">
        <Button variant="ghost" size="sm" icon="folder-open" onClick={pick}>
          Add folder…
        </Button>
        <div className="grow" />
        <Button variant="primary" size="sm" disabled={!folders.length} onClick={create}>
          Add project
        </Button>
      </div>
    </Popover>
  );
}
