import { Icon } from "./icon";

interface Props {
  /** 11px by default, as GPUI's extra-small spinner. */
  size?: number;
  /** Amber by default: something is at work. */
  color?: string;
  label?: string;
}

export function Spinner({ size = 11, color = "var(--amber)", label }: Props) {
  return (
    <span className="spinner" role={label ? "status" : undefined} aria-label={label} style={{ color, width: size, height: size }}>
      <Icon name="loader-circle" size={size} />
    </span>
  );
}
