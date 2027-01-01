// The inspector (side.rs's side_view): a heading with the page's own
// buttons, then Context, Changes (the git views' page) or Files.
import { Button, Icon } from "../ui";
import { ChangesPage, RepoPicker } from "../git";
import { open as pickFiles } from "@tauri-apps/plugin-dialog";
import { ipc } from "../ipc";
import { ContextPage } from "./context-page";
import { useCurrent } from "./current";
import { FilesPage, filesRequests } from "./files-page";
import { keysFor, run } from "./commands";
import { SIDE_TITLE, useWorkspace } from "./workspace";

const SIDE_ICON = { context: "asterisk", changes: "branch", files: "files" } as const;

export function SidePanel() {
  const { side } = useWorkspace();
  const { project, roots } = useCurrent();
  return (
    <div className="side-panel">
      <div className="side-heading">
        <Icon name={SIDE_ICON[side]} size={14} className="muted" />
        <div className="side-title">{SIDE_TITLE[side]}</div>
        {side === "context" && project?.path && (
          <Button
            variant="ghost"
            size="sm"
            icon="folder-plus"
            tooltip="Add a folder to this project"
            onClick={async () => {
              const picked = await pickFiles({ directory: true, multiple: true, title: "Add folder" }).catch(() => null);
              const folders = Array.isArray(picked) ? picked : picked ? [picked] : [];
              if (folders.length) ipc.addFolders(project.id, folders).catch(() => {});
            }}
          />
        )}
        {side === "changes" && roots.length > 0 && <RepoPicker folders={roots} />}
        {side === "files" && roots.length > 0 && (
          <>
            <Button variant="ghost" size="sm" icon="plus" tooltip="New file" onClick={() => filesRequests.create?.(false)} />
            <Button variant="ghost" size="sm" icon="search" tooltip="Go to file" keys={keysFor("find_in_files")} onClick={() => run("find_in_files")} />
          </>
        )}
      </div>
      {side === "context" && <ContextPage />}
      {side === "files" && <FilesPage />}
      {side === "changes" && project && (
        <ChangesPage folders={roots} projectId={project.id} />
      )}
    </div>
  );
}
