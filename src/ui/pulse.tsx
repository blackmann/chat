import type { CSSProperties, ReactNode } from "react";

interface Props {
  /** Any CSS colour; orange, for an agent at work, by default. */
  color?: string;
  /** Breathing; off, it sits still. */
  active?: boolean;
  /** What breathes: a dot of `size` by default, or a count pill. */
  children?: ReactNode;
  size?: number;
}

/**
 * Something breathing while an agent works, as the rail's pulse: a halo
 * swells out of it, fading as it goes, once every 2.4s, with no still gap
 * before the next beat.
 */
export function Pulse({ color = "var(--orange)", active = true, children, size = 8 }: Props) {
  // The halo starts as big as its core: 8px smaller than it ends. A count pill is 14px tall.
  const core = children ? 14 : size;
  return (
    <span className="pulse" data-active={active || undefined} style={{ color, "--pulse-from": core / (core + 8) } as CSSProperties}>
      {children ?? <span className="pulse-dot" style={{ width: size, height: size }} />}
    </span>
  );
}
