import type { KeyboardEvent } from "react";
import { Icon, type IconName } from "./icon";

export interface Segment<T extends string> {
  value: T;
  label?: string;
  icon?: IconName;
  /** For segments with only an icon. */
  title?: string;
}

interface Props<T extends string> {
  value: T;
  segments: Segment<T>[];
  onChange: (value: T) => void;
  "aria-label"?: string;
  className?: string;
}

/** One of a few, side by side in a track: the chosen one raised on the page's colour. */
export function Segmented<T extends string>({ value, segments, onChange, className = "", ...rest }: Props<T>) {
  const onKeyDown = (event: KeyboardEvent) => {
    const at = segments.findIndex((s) => s.value === value);
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = segments[(at + step + segments.length) % segments.length];
    onChange(next.value);
    (event.currentTarget.querySelector(`[data-value="${next.value}"]`) as HTMLElement | null)?.focus();
  };
  return (
    <div className={`segmented ${className}`} role="radiogroup" aria-label={rest["aria-label"]} onKeyDown={onKeyDown}>
      {segments.map((segment) => {
        const on = segment.value === value;
        return (
          <button
            key={segment.value}
            type="button"
            role="radio"
            aria-checked={on}
            aria-label={segment.label ? undefined : segment.title}
            title={segment.label ? undefined : segment.title}
            tabIndex={on ? 0 : -1}
            data-value={segment.value}
            className="segment"
            onClick={() => onChange(segment.value)}
          >
            {segment.icon && <Icon name={segment.icon} size={13} />}
            {segment.label && <span>{segment.label}</span>}
          </button>
        );
      })}
    </div>
  );
}
