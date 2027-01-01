// The mission card, opened from the mail icon at the foot of the rail
// (missions.rs). It never opens by itself: the icon gets a dot when a
// mission waits on you, and clicking anywhere else puts the card away.
//
// The PIN shows in a row of eight cells, edge to edge, centred, with the
// cells it doesn't use hatched. Accepting rolls the digits in, then a bar
// drains while they're on show. Recall takes digits from the keyboard; a
// wrong answer shakes, and a miss on the last try rolls each wrong digit on
// to the right one, with the ones remembered marked green.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useSettings } from "../ipc";
import { Icon, Popover, Tooltip } from "../ui";
import { CELL_H, fixFrame, fixGlyphs, fixTiming, heading, lead, rollInGlyphs, rollInOffset, rollMs, SHAKE_MS, shakeAt, SLOTS, TRIES, type Mission, type MissionsView, type Tone } from "./pin";
import "./missions.css";

const CARD_W = 232;

// ── The mailbox, as the backend pushes it ───────────────────────────────────

let mailbox: MissionsView = { on: true, active: null, streak: 0 };
const listeners = new Set<() => void>();
let stop: (() => void) | null = null;
const set = (next: MissionsView) => {
  mailbox = next;
  for (const l of [...listeners]) l();
};
function subscribe(listener: () => void) {
  listeners.add(listener);
  if (listeners.size === 1) {
    let live = true;
    let unlisten: (() => void) | undefined;
    let pushed = false;
    listen<MissionsView>("missions", (e) => {
      pushed = true;
      set(e.payload);
    }).then((fn) => (live ? (unlisten = fn) : fn()));
    invoke<MissionsView>("missions_state")
      .then((v) => !pushed && set(v))
      .catch(() => {});
    stop = () => {
      live = false;
      unlisten?.();
    };
  }
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      stop?.();
      stop = null;
    }
  };
}
export const useMissions = () => useSyncExternalStore(subscribe, () => mailbox);

/** Frames while `on`, so what's drawn from the clock moves. */
function useFrames(on: boolean) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!on) return;
    let frame = requestAnimationFrame(function step() {
      tick((n) => n + 1);
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [on]);
}

// ── The rail's button ───────────────────────────────────────────────────────

/** The mail icon: a dot when a mission waits on you, greyed with none. Off
 *  with the `missions` setting. */
export function MissionsButton() {
  const settings = useSettings();
  const { active, streak } = useMissions();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const on = settings?.missions !== false;
  const phase = active?.phase.kind;
  // The PIN's time on show is up: the card goes with it.
  const wasShowing = useRef(false);
  useEffect(() => {
    if (wasShowing.current && phase === "waiting") setOpen(false);
    wasShowing.current = phase === "showing";
  }, [phase]);
  useEffect(() => {
    if (!on) setOpen(false);
  }, [on]);
  if (!on) return null;
  const close = () => {
    setOpen(false);
    // A finished mission goes with the card, emptying the mailbox.
    if (active?.phase.kind === "done") invoke("mission_put_away").catch(() => {});
  };
  const tip = !active ? "No missions" : phase === "offered" ? "A mission is waiting" : phase === "recall" ? "Time to enter the PIN" : "Mission";
  const needsYou = phase === "offered" || phase === "recall";
  const due = phase === "recall";
  const mail = (
    <button
      ref={button}
      type="button"
      className="mission-button"
      data-testid="mission-button"
      data-open={open || undefined}
      data-empty={!active || undefined}
      disabled={!active}
      aria-label={tip}
      onClick={() => (open ? close() : active && setOpen(true))}
    >
      <Icon name="mail" size={14} />
      {needsYou && <span className="mission-dot" data-due={due || undefined} />}
    </button>
  );
  return (
    <>
      <Tooltip content={tip} side="right" disabled={open}>
        {mail}
      </Tooltip>
      <Popover open={open && !!active} anchor={button.current} onClose={close} side="above" align="start" gap={6}>
        {active && <MissionCard mission={active} streak={streak} onClose={close} />}
      </Popover>
    </>
  );
}

// ── The card ────────────────────────────────────────────────────────────────

export function MissionCard({ mission: m, streak, onClose }: { mission: Mission; streak: number; onClose: () => void }) {
  const [entry, setEntry] = useState("");
  const [shaking, setShaking] = useState(false);
  // Wrong answers shaken, to key each shake; and when the last one landed.
  const [shakes, setShakes] = useState(0);
  const [missedAt, setMissedAt] = useState<number | null>(null);
  const card = useRef<HTMLDivElement>(null);
  const strip = useRef<HTMLDivElement>(null);
  const n = m.pin.length;
  const phase = m.phase;
  const [title, sub] = heading(phase, n);
  useFrames(phase.kind === "showing" || (phase.kind === "done" && !phase.solved && missedAt != null && performance.now() - missedAt < 2500));

  useEffect(() => card.current?.focus({ preventScroll: true }), []);

  // A wrong answer shakes the row, tinted red as it goes.
  useLayoutEffect(() => {
    const el = strip.current;
    if (!shakes || !el) return;
    const frames = Array.from({ length: 21 }, (_, k) => ({ transform: `translateX(${shakeAt(k / 20)}px)` }));
    el.animate(frames, { duration: SHAKE_MS });
    const tint = el.querySelector<HTMLElement>(".mission-shake");
    tint?.animate([{ opacity: 0.2 }, { opacity: 0 }], { duration: SHAKE_MS });
  }, [shakes]);

  const accept = () => invoke("mission_accept", { rollMs: rollMs(n - 1) }).catch(() => {});
  const submit = async (answer: string) => {
    const right = await invoke<boolean | null>("mission_submit", { answer }).catch(() => null);
    if (right !== false) return;
    setShakes((s) => s + 1);
    // A last wrong try shows the PIN instead; any other clears for the next.
    if (phase.kind === "recall" && phase.tries + 1 < TRIES) {
      setShaking(true);
      setTimeout(() => {
        setShaking(false);
        setEntry("");
      }, SHAKE_MS);
    } else setMissedAt(performance.now());
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Shortcuts carry on to the rest of the app.
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    e.stopPropagation();
    if (e.key === "Escape") return onClose();
    if (e.key === "Enter" && phase.kind === "offered") return void accept();
    if (phase.kind !== "recall" || shaking) return;
    if (e.key === "Backspace") setEntry((s) => s.slice(0, -1));
    else if (/^\d$/.test(e.key) && entry.length < n) {
      const next = entry + e.key;
      setEntry(next);
      if (next.length === n) submit(next);
    }
  };

  const now = Date.now();
  const digit = (text: string, tone: Tone = "text") => (
    <span className="mission-digit" data-tone={tone}>
      {text}
    </span>
  );
  const pip = <span className="mission-pip" />;
  let cells: ReactNode[];
  switch (phase.kind) {
    case "offered":
      cells = Array.from({ length: n }, () => digit("/", "quiet"));
      break;
    case "showing":
      cells = Array.from({ length: n }, (_, i) => {
        const glyphs = rollInGlyphs(m.id, m.pin, i);
        return <Reel glyphs={glyphs} offset={rollInOffset(glyphs.length, i, now - phase.since)} />;
      });
      break;
    case "waiting":
      cells = Array.from({ length: n }, () => pip);
      break;
    case "recall":
      cells = Array.from({ length: n }, (_, i) =>
        i < entry.length ? (
          digit(entry[i])
        ) : i === entry.length ? (
          <span className="mission-cursor">
            {pip}
            <i />
          </span>
        ) : (
          pip
        ),
      );
      break;
    case "done": {
      const guess = m.guess ?? "";
      const since = missedAt == null ? Infinity : performance.now() - missedAt;
      cells = [...m.pin].map((want, i) => {
        const given = guess[i];
        if (phase.solved) return digit(want);
        // Remembered: marked green.
        if (given === want)
          return (
            <span className="mission-kept">
              {digit(want)}
            </span>
          );
        const glyphs = fixGlyphs(given ?? "0", want);
        const steps = glyphs.length - 1;
        const { offset, tint } = since === Infinity ? { offset: steps, tint: 0 } : fixFrame(i, steps, Math.min(since, fixTiming(i, steps).total));
        return <Reel glyphs={glyphs} offset={offset} tint={tint} />;
      });
      break;
    }
  }

  const foot =
    phase.kind === "offered" ? (
      <button type="button" className="mission-accept" data-testid="mission-accept" onClick={accept}>
        Accept
      </button>
    ) : phase.kind === "showing" || phase.kind === "waiting" ? (
      <span className="mission-note">asks later</span>
    ) : phase.kind === "recall" ? (
      <span className="mission-note">{`${phase.tries + 1}/${TRIES}`}</span>
    ) : null;

  const timer =
    phase.kind === "showing"
      ? (() => {
          const start = phase.since + rollMs(n - 1);
          const left = (phase.until - Math.max(now, start)) / Math.max(phase.until - start, 1);
          return (
            <div className="mission-timer">
              <div style={{ width: `${Math.min(1, Math.max(0, left)) * 100}%` }} />
            </div>
          );
        })()
      : null;

  const first = lead(n);
  return (
    <div ref={card} className="mission-card" data-testid="mission-card" tabIndex={-1} style={{ width: CARD_W }} onKeyDown={onKeyDown}>
      <div className="mission-head">
        <div className="mission-title">{title}</div>
        <div className="mission-sub">{sub}</div>
      </div>
      <div ref={strip} className="mission-strip" style={{ height: CELL_H }}>
        {Array.from({ length: SLOTS }, (_, i) => {
          const content = i >= first && i < first + n ? cells[i - first] : null;
          return (
            <div key={i} className="mission-cell" data-unused={content == null || undefined}>
              {content ?? <Hatch />}
            </div>
          );
        })}
        {phase.kind === "done" && phase.solved && <div className="mission-solved" />}
        <div className="mission-shake" />
      </div>
      <div className="mission-foot">
        <span className="mission-streak" data-on={streak > 0 || undefined}>
          <Icon name="flame" size={13} />
          {streak}
        </span>
        {foot}
      </div>
      {timer}
    </div>
  );
}

/** A column of glyphs, each a cell high, slid up by `offset` cells. */
function Reel({ glyphs, offset, tint = 0 }: { glyphs: [string, Tone][]; offset: number; tint?: number }) {
  return (
    <span className="mission-reel-cell" style={tint > 0 ? { background: `color-mix(in srgb, var(--red) ${(tint * 100).toFixed(1)}%, transparent)` } : undefined}>
      <span className="mission-reel" style={{ transform: `translateY(${-offset * CELL_H}px)` }}>
        {glyphs.map(([g, tone], k) => (
          <span key={k} className="mission-digit" data-tone={tone} style={{ height: CELL_H }}>
            {g}
          </span>
        ))}
      </span>
    </span>
  );
}

/** Thin 45° lines across a cell that takes no digit. */
function Hatch() {
  return <span className="mission-hatch" />;
}
