import type { ReactNode } from "react";
import { Icon, type IconName } from "../ui";
import { splitPath } from "../ui/line";

/**
 * Where a pane's content came from, as panes.rs drew it: a path whose folders
 * give way to an ellipsis first, and whatever belongs at the far end.
 */
export function PaneHeader({ icon, path, children }: { icon: IconName; path: string; children?: ReactNode }) {
  const [name, dir] = splitPath(path);
  return (
    <div className="pane-header">
      <Icon name={icon} size={13} className="pane-header-icon" />
      <div className="pane-header-path">
        {dir && <span className="pane-header-dir">{dir}/</span>}
        <span className="pane-header-name">{name}</span>
      </div>
      {children && <div className="pane-header-trailing">{children}</div>}
    </div>
  );
}
