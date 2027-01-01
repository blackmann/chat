import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

/** The thumb's diameter; the track is a little taller so the thumb sits inside it. */
const THUMB = 16;
const TRACK = 20;
/** Where the first and last stops sit, in from the track's ends. */
const INSET = TRACK / 2;

interface Props {
  /** How many stops along the track, from least to most. */
  stops: number;
  /** Which stop it's at. */
  value: number;
  onChange: (value: number) => void;
  "aria-label"?: string;
  /** What each stop is called, read out as it moves. */
  names?: string[];
}

/** Stops along a track, as reasoning effort's: filled to the thumb, dots at the others. */
export function Slider({ stops, value, onChange, names, ...rest }: Props) {
  const track = useRef<HTMLDivElement>(null);
  const [dragging, setDragging] = useState(false);
  const steps = Math.max(1, stops);
  const share = (i: number) => (steps > 1 ? i / (steps - 1) : 0);
  // The centre of stop `i`, along a track inset at both ends.
  const at = (i: number) => `calc(${INSET}px + (100% - ${INSET * 2}px) * ${share(i)})`;

  const slide = (x: number) => {
    const box = track.current!.getBoundingClientRect();
    const span = Math.max(1, box.width - INSET * 2);
    const fraction = Math.min(1, Math.max(0, (x - box.left - INSET) / span));
    const step = Math.round(fraction * (steps - 1));
    if (step !== value) onChange(step);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const next = { ArrowRight: value + 1, ArrowUp: value + 1, ArrowLeft: value - 1, ArrowDown: value - 1, Home: 0, End: steps - 1 }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    const clamped = Math.min(steps - 1, Math.max(0, next));
    if (clamped !== value) onChange(clamped);
  };

  return (
    <div
      ref={track}
      className="slider"
      role="slider"
      tabIndex={0}
      aria-label={rest["aria-label"]}
      aria-valuemin={0}
      aria-valuemax={steps - 1}
      aria-valuenow={value}
      aria-valuetext={names?.[value]}
      data-dragging={dragging || undefined}
      style={{ height: TRACK }}
      onKeyDown={onKeyDown}
      onPointerDown={(event: PointerEvent) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        setDragging(true);
        slide(event.clientX);
      }}
      onPointerMove={(event) => dragging && slide(event.clientX)}
      onLostPointerCapture={() => setDragging(false)}
    >
      {/* The filled part runs from the start to the thumb. */}
      <div className="slider-fill" style={{ width: `calc(${at(value)} + ${TRACK / 2}px)` }} />
      {Array.from({ length: steps }, (_, i) =>
        i === value ? null : <span key={i} className="slider-stop" data-filled={i < value || undefined} style={{ left: `calc(${at(i)} - 1.5px)` }} />,
      )}
      <span className="slider-thumb" style={{ left: `calc(${at(value)} - ${THUMB / 2}px)`, width: THUMB, height: THUMB, top: (TRACK - THUMB) / 2 }} />
    </div>
  );
}
