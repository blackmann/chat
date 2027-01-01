import { useRef, useState, type KeyboardEvent } from "react";

const STEP = 16;

interface Props {
  label: string;
  /** The side of its panel it sits on. */
  edge: "right" | "left" | "top" | "bottom";
  /** The panel's size now. */
  size: number;
  min: number;
  max: number;
  onResize: (size: number) => void;
  /** Once a drag ends: where to keep the size for next time. */
  onCommit?: (size: number) => void;
  onReset?: () => void;
}

/**
 * A panel's edge that resizes it: nothing to see until the pointer reaches it,
 * then a line, firmer while it's dragged.
 */
export function Resizer({ label, edge, size, min, max, onResize, onCommit, onReset }: Props) {
  const [active, setActive] = useState(false);
  const start = useRef({ pointer: 0, size: 0 });
  const last = useRef(size);
  const across = edge === "left" || edge === "right";
  // Dragging towards the panel's far side grows it.
  const sign = edge === "right" || edge === "bottom" ? 1 : -1;
  const resize = (next: number) => {
    last.current = Math.min(max, Math.max(min, next));
    onResize(last.current);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const grow = { right: "ArrowRight", left: "ArrowLeft", top: "ArrowUp", bottom: "ArrowDown" }[edge];
    const shrink = { right: "ArrowLeft", left: "ArrowRight", top: "ArrowDown", bottom: "ArrowUp" }[edge];
    if (event.key !== grow && event.key !== shrink) return;
    event.preventDefault();
    resize(size + (event.key === grow ? STEP : -STEP));
    onCommit?.(last.current);
  };

  return (
    <div
      className="resizer"
      data-edge={edge}
      data-active={active || undefined}
      role="separator"
      aria-label={label}
      aria-orientation={across ? "vertical" : "horizontal"}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      tabIndex={0}
      onKeyDown={onKeyDown}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        start.current = { pointer: across ? event.clientX : event.clientY, size };
        last.current = size;
        setActive(true);
      }}
      onPointerMove={(event) => {
        if (!active) return;
        const moved = (across ? event.clientX : event.clientY) - start.current.pointer;
        resize(start.current.size + sign * moved);
      }}
      onLostPointerCapture={() => {
        setActive(false);
        onCommit?.(last.current);
      }}
      onDoubleClick={onReset}
    />
  );
}
