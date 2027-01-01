import type { ReactNode } from "react";
import { Icon, type IconName } from "./icon";

interface Props {
  icon: IconName;
  title: ReactNode;
  detail?: ReactNode;
  /** A button or two under the words. */
  children?: ReactNode;
}

/** A centred placeholder for when there's nothing to show. */
export function EmptyState({ icon, title, detail, children }: Props) {
  return (
    <div className="empty-state">
      <Icon name={icon} size={22} className="empty-state-icon" />
      <div className="empty-state-title">{title}</div>
      {detail && <div className="empty-state-detail">{detail}</div>}
      {children && <div className="empty-state-actions">{children}</div>}
    </div>
  );
}
