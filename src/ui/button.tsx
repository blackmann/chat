import type { ButtonHTMLAttributes, Ref } from "react";
import { Icon, type IconName } from "./icon";
import { Spinner } from "./spinner";
import { Tooltip } from "./tooltip";

export type ButtonVariant = "secondary" | "ghost" | "outline" | "primary" | "danger";
/** Squares of 19, 22, 24 and 28px when there's only an icon; 19 to 30px tall with a label. */
export type ButtonSize = "xs" | "sm" | "md" | "lg";

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  ref?: Ref<HTMLButtonElement>;
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: IconName;
  iconSize?: number;
  /** A pill, rounded at the ends. */
  round?: boolean;
  /** Shown as on, as an open panel's toggle is. */
  selected?: boolean;
  /** A spinner in place of the icon, and no clicks. */
  loading?: boolean;
  tooltip?: string;
  /** A binding to show in the tooltip, such as `secondary-b`. */
  keys?: string;
}

const ICON: Record<ButtonSize, number> = { xs: 12, sm: 14, md: 14, lg: 15 };

/**
 * GPUI Component's button, in the variants the app used. Without a label
 * it's a square icon button, quiet until the pointer reaches it.
 */
export function Button({
  variant = "secondary",
  size = "sm",
  icon,
  iconSize,
  round,
  selected,
  loading,
  tooltip,
  keys,
  className = "",
  children,
  type = "button",
  disabled,
  ...rest
}: ButtonProps) {
  const square = children === undefined || children === null || children === false;
  const button = (
    <button
      {...rest}
      type={type}
      className={`button ${className}`}
      data-variant={variant}
      data-size={size}
      data-square={square || undefined}
      data-round={round || undefined}
      data-selected={selected || undefined}
      aria-pressed={selected}
      aria-label={rest["aria-label"] ?? (square ? tooltip : undefined)}
      aria-busy={loading || undefined}
      disabled={disabled || loading}
    >
      {loading ? <Spinner size={iconSize ?? ICON[size]} color="currentColor" /> : icon && <Icon name={icon} size={iconSize ?? ICON[size]} />}
      {!square && <span className="button-label">{children}</span>}
    </button>
  );
  // Always in a tooltip, so the button isn't remounted as its tooltip comes and goes.
  return (
    <Tooltip content={tooltip} keys={keys} disabled={!tooltip}>
      {button}
    </Tooltip>
  );
}

interface ToggleProps extends Omit<ButtonProps, "variant" | "selected" | "children"> {
  icon: IconName;
  /** On reads through colour: the icon turns blue. */
  on: boolean;
}

/** An icon toggle that reads as "on" through colour, as ui.rs's `toggle`: a 22px square with a 14px icon. */
export function IconToggle({ on, className = "", ...rest }: ToggleProps) {
  return <Button {...rest} variant="ghost" className={`icon-toggle ${className}`} data-on={on || undefined} aria-pressed={on} />;
}
