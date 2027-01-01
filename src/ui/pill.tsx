import type { ReactNode } from "react";

interface Props {
  children: ReactNode;
  /** Text and fill, any CSS colours: a state's colour on its tint, as `var(--green)` on `var(--green-tint)`. */
  color?: string;
  background?: string;
  className?: string;
  title?: string;
}

/** A short label in mono on a tinted chip: "new", "main", "+2". */
export function Pill({ children, color = "var(--muted)", background = "var(--hover)", className = "", title }: Props) {
  return (
    <span className={`pill ${className}`} style={{ color, background }} title={title}>
      {children}
    </span>
  );
}
