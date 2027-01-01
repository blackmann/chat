import type { ReactNode } from "react";
import { CountBadge } from "./count-badge";

interface Props {
  title: ReactNode;
  count?: number;
  /** Buttons at the far end. */
  children?: ReactNode;
  className?: string;
}

/** A quiet heading inside a side panel, 30px tall. */
export function SectionHeading({ title, count, children, className = "" }: Props) {
  return (
    <div className={`section-heading ${className}`}>
      <span>{title}</span>
      {count !== undefined && <CountBadge count={count} />}
      {children && <span className="section-heading-end">{children}</span>}
    </div>
  );
}
