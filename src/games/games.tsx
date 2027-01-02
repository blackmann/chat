// What an empty thread shows: cartridges stacked on a shelf in the middle,
// and the game whose cartridge was picked. A game plays only while it has the
// keys: writing in the composer pauses it, and sending puts it away for the
// next empty thread. Escape goes back to the shelf.
import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import type { ThreadId } from "../ipc";
import { Button, Segmented } from "../ui";
import { atRest, CART_H, drawCartridge, footprint, pointedAt, poseFor, SHELF_W, shelve } from "./cartridge";
import { LEVELS, type Level } from "./chess";
import { chessCamera, drawChess, drawMarbles, drawTyping, marblesCamera, squareAt } from "./draw";
import { ease, useCanvas, type Camera, type Frame } from "./pen";
import { play, setSound } from "./sound";
import { GAMES, isPaused, keep, kept, marblesGame, openIn, puzzle, typingGame, type GameId } from "./store";
import "./games.css";

const calm = () => window.matchMedia("(prefers-reduced-motion: reduce)").matches;

export function Games({ thread }: { thread: ThreadId }) {
  const [game, setGame] = useState<GameId | null>(() => openIn.get(thread) ?? null);
  // Only what was just picked takes the keys; a thread come back to leaves them with the composer.
  const [started, setStarted] = useState(false);
  const [left, setLeft] = useState<GameId | null>(null);
  const open = (id: GameId) => {
    openIn.set(thread, id);
    setStarted(true);
    setGame(id);
  };
  const close = () => {
    openIn.delete(thread);
    keep();
    setLeft(game);
    setGame(null);
  };
  if (!game) return <Shelf onPick={open} focus={left} />;
  const Game = { chess: ChessGame, typing: TypingGame, marbles: MarblesGame }[game];
  return <Game take={started} onClose={close} />;
}

// ── The shelf ───────────────────────────────────────────────────────────────

/** Seconds for the one picked to come to the middle, and then to open. */
const COME = 0.36;
const OPEN = 0.3;

function Shelf({ onPick, focus }: { onPick: (id: GameId) => void; focus: GameId | null }) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const count = GAMES.length;
  /** The one that's out, by the pointer or the keyboard. */
  const [out, setOut] = useState<number | null>(null);
  const [size, setSize] = useState<[number, number]>([0, 0]);
  const scale = Math.min(1, size[0] / (SHELF_W + 24), size[1] / (CART_H + 24));
  const lean = useRef<[number, number]>([0, 0]);
  const poses = useRef(shelve(count, null).map(atRest));
  const picked = useRef<{ i: number; time: number; from: number } | null>(null);

  const wake = useCanvas(canvas, (frame) => {
    const { g, w, h, c, dt } = frame;
    if (w !== size[0] || h !== size[1]) setSize([w, h]);
    const fit = Math.min(1, w / (SHELF_W + 24), h / (CART_H + 24));
    const still = calm();
    const go = picked.current;
    const front = go ? go.i : out;
    const spots = shelve(count, front);
    let moving = false;
    poses.current.forEach((p, i) => {
      const live = i === front;
      const to = { ...poseFor(live, ...(go ? ([0, 0] as [number, number]) : lean.current)), x: spots[i] };
      const near = (key: "x" | "yaw" | "pitch" | "lift" | "awake", rate: number) => {
        p[key] = still ? to[key] : ease(p[key], to[key], dt, rate);
        if (p[key] !== to[key]) moving = true;
      };
      near("x", 11);
      near("yaw", 10);
      near("pitch", 10);
      near("lift", 10);
      near("awake", 6);
      if (still) p.awake = 0;
      p.time += dt;
    });
    const draw = (i: number, x: number, size: number) => drawCartridge(frame, GAMES[i].id, GAMES[i].name, isPaused(GAMES[i].id), i === front, poses.current[i], w / 2 + x * fit, h / 2, fit * size);
    const veil = (amount: number) => {
      g.globalAlpha = Math.min(1, amount);
      g.fillStyle = c.page;
      g.fillRect(0, 0, w, h);
      g.globalAlpha = 1;
    };
    // Each stands in front of the one to its left.
    for (let i = 0; i < count; i++) if (i !== go?.i) draw(i, poses.current[i].x, 1);
    if (!go) return moving || (front !== null && !still);
    // Picked: the others fade as it comes to the middle, then it opens into the game.
    go.time += dt;
    const come = Math.min(1, go.time / COME);
    const open = Math.max(0, (go.time - COME) / OPEN);
    veil(come * 1.6);
    draw(go.i, go.from * (1 - come) ** 3, 1 + 1.6 * open ** 2);
    veil(open ** 2);
    if (open < 1) return true;
    onPick(GAMES[go.i].id);
    return false;
  });
  useEffect(wake, [out, wake]);

  useEffect(() => {
    const at = GAMES.findIndex((g) => g.id === focus);
    root.current?.querySelectorAll("button")[at]?.focus({ preventScroll: true });
  }, [focus]);

  const pick = (i: number) => {
    if (picked.current) return;
    play("insert");
    if (calm()) return onPick(GAMES[i].id);
    setOut(i);
    picked.current = { i, time: 0, from: poses.current[i].x };
    wake();
  };
  /** The cartridge under the pointer; none above or below the shelf, or well to its sides. */
  const under = (e: { clientX: number; clientY: number }): number | null => {
    const box = root.current!.getBoundingClientRect();
    const x = (e.clientX - box.left - box.width / 2) / scale;
    const y = (e.clientY - box.top - box.height / 2) / scale;
    if (Math.abs(y) > CART_H / 2 || Math.abs(x) > SHELF_W / 2) return null;
    const at = pointedAt(count, out, x);
    if (at !== null) lean.current = [Math.max(-0.5, Math.min(0.5, (x - shelve(count, at)[at]) / 196)), y / CART_H];
    return at;
  };
  return (
    <div
      ref={root}
      className="games games-shelf"
      data-testid="games"
      role="group"
      aria-label="Games"
      onPointerMove={(e) => {
        if (picked.current) return;
        setOut(under(e));
        wake();
      }}
      onPointerLeave={() => !picked.current && setOut(null)}
      onClick={(e) => {
        // A press from the keyboard is the button's own.
        const at = e.detail === 0 ? [...root.current!.querySelectorAll("button")].findIndex((b) => b.contains(e.target as Node)) : (under(e) ?? -1);
        if (at >= 0) pick(at);
      }}
    >
      <canvas ref={canvas} aria-hidden />
      {GAMES.map(({ id, name }, i) => {
        const [left, width] = footprint(count, out, i);
        return (
          <button
            key={id}
            type="button"
            className="games-cartridge"
            data-game={id}
            data-out={out === i || undefined}
            aria-label={isPaused(id) ? `Go on with ${name}` : `Play ${name}`}
            style={{ left: `calc(50% + ${left * scale}px)`, width: width * scale, height: CART_H * scale }}
            onFocus={(e) => {
              if (!e.currentTarget.matches(":focus-visible")) return;
              lean.current = [0, 0];
              setOut(i);
            }}
            onBlur={() => !picked.current && setOut((o) => (o === i ? null : o))}
            onKeyDown={(e) => {
              const step = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
              if (step) (root.current!.querySelectorAll("button")[i + step] as HTMLElement | undefined)?.focus();
              // A space would go to the composer.
              else if (e.key === " ") pick(i);
              else return;
              e.preventDefault();
            }}
          />
        );
      })}
    </div>
  );
}

// ── The stage ───────────────────────────────────────────────────────────────

interface GameProps {
  /** Take the keys as it shows. */
  take: boolean;
  onClose: () => void;
}

interface StageProps extends GameProps {
  id: GameId;
  name: string;
  /** Beside the name, in the middle, and at the end of the line above. */
  middle?: ReactNode;
  status: ReactNode;
  /** Over the game, once it's done. */
  end?: ReactNode;
  /** Draws a frame; `playing` is false while paused. True while there's more to come. */
  draw: (frame: Frame, playing: boolean) => boolean;
  onKey?: (e: KeyboardEvent) => void;
  onPoint?: (x: number, y: number) => void;
  onPress?: (x: number, y: number, e: PointerEvent) => void;
  /** Waits for no one: no pausing, and the press that brings it back counts. */
  patient?: boolean;
}

function Stage({ id, name, take, onClose, middle, status, end, draw, onKey, onPoint, onPress, patient }: StageProps) {
  const root = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [playing, setPlaying] = useState(false);
  const [sound, setOn] = useState(kept.sound);
  const wake = useCanvas(canvas, (frame) => draw(frame, playing));
  useEffect(wake);

  // Playing is having the keys, in a window that's in front.
  useEffect(() => {
    const el = root.current!;
    const look = () => setPlaying(document.hasFocus() && el.contains(document.activeElement));
    const soon = () => queueMicrotask(look);
    if (take) el.focus({ preventScroll: true });
    look();
    el.addEventListener("focusin", look);
    el.addEventListener("focusout", soon);
    window.addEventListener("focus", look);
    window.addEventListener("blur", look);
    return () => {
      el.removeEventListener("focusin", look);
      el.removeEventListener("focusout", soon);
      window.removeEventListener("focus", look);
      window.removeEventListener("blur", look);
    };
  }, [take]);

  // Put away whenever it stops: a message sent, another thread, the app quit.
  useEffect(() => {
    if (!playing) keep();
  }, [playing]);
  useEffect(() => {
    window.addEventListener("pagehide", keep);
    return () => {
      window.removeEventListener("pagehide", keep);
      keep();
    };
  }, []);

  const at = (e: PointerEvent): [number, number] => {
    const box = canvas.current!.getBoundingClientRect();
    return [e.clientX - box.left, e.clientY - box.top];
  };
  return (
    <div
      ref={root}
      className="games games-play"
      data-testid="game"
      data-game={id}
      data-paused={!playing || undefined}
      tabIndex={-1}
      aria-label={name}
      onKeyDown={(e) => {
        if (e.defaultPrevented || e.nativeEvent.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
        if (e.key === "Escape") {
          e.preventDefault();
          onClose();
          return;
        }
        // Keys on a control are the control's; any other letter stays out of the composer.
        const control = (e.target as HTMLElement).closest("button");
        if (!control) onKey?.(e);
        if (!control && e.key.length === 1) e.preventDefault();
        wake();
      }}
    >
      <div className="games-line">
        <div className="games-title">
          <Button variant="ghost" icon="chevron-left" onClick={onClose}>
            Games
          </Button>
          <span>{name}</span>
        </div>
        {middle}
        <div className="games-status">
          {status}
          <Button
            variant="ghost"
            icon={sound ? "volume-2" : "volume-x"}
            tooltip={sound ? "Turn sounds off" : "Turn sounds on"}
            onClick={() => {
              setSound(!sound);
              setOn(!sound);
            }}
          />
        </div>
      </div>
      <div className="games-stage">
        <canvas
          ref={canvas}
          aria-hidden
          onPointerMove={(e) => {
            if (!playing && !patient) return;
            onPoint?.(...at(e));
            wake();
          }}
          onPointerDown={(e) => {
            if (e.button !== 0 && e.button !== 2) return;
            // Taken by hand: the web view gives a press's focus late, or not at all.
            e.preventDefault();
            root.current?.focus({ preventScroll: true });
            onPoint?.(...at(e));
            if (playing || patient) onPress?.(...at(e), e);
            wake();
          }}
          onContextMenu={(e) => e.preventDefault()}
        />
        {end || (!playing && !patient && <div className="games-note">Paused. Click to go on.</div>)}
      </div>
    </div>
  );
}

/** Draws the view again when what the line above says has changed. */
function useSaid() {
  const said = useRef("");
  const [, again] = useState(0);
  return useCallback((...now: unknown[]) => {
    const next = now.join("|");
    if (next === said.current) return;
    said.current = next;
    again((n) => n + 1);
  }, []);
}

const Figure = ({ label, value }: { label: string; value: ReactNode }) => (
  <span className="games-figure">
    {label} <b>{value}</b>
  </span>
);

function End({ title, detail, onAgain }: { title: string; detail: string; onAgain: () => void }) {
  return (
    <div className="games-end" role="status">
      <strong>{title}</strong>
      <span>{detail}</span>
      <Button variant="primary" size="md" onClick={onAgain}>
        Play again
      </Button>
    </div>
  );
}

// ── The games ───────────────────────────────────────────────────────────────

const LEVEL_NAMES: Record<Level, string> = { easy: "Easy", medium: "Medium", hard: "Hard" };

function ChessGame(props: GameProps) {
  const [level, setLevel] = useState<Level>(kept.level);
  const game = puzzle(level);
  game.hear = play;
  const [, again] = useState(0);
  const said = useSaid();
  const camera = useRef<Camera | null>(null);
  const turn = useRef(0.12);
  const lean = useRef(0);
  const next = () => {
    puzzle(level, true);
    again((n) => n + 1);
  };
  const status = game.solved ? "Checkmate" : game.slide?.back ? "Not that one" : game.yours ? `${game.white ? "White" : "Black"} to move, mate in ${game.left}` : "…";
  return (
    <Stage
      {...props}
      id="chess"
      name="Chess"
      patient
      middle={
        <Segmented
          aria-label="Difficulty"
          value={level}
          segments={LEVELS.map((value) => ({ value, label: LEVEL_NAMES[value] }))}
          onChange={(l) => {
            kept.level = l;
            setLevel(l);
          }}
        />
      }
      status={
        <>
          <span data-testid="game-status" role="status">
            {status}
          </span>
          <Figure label="Rating" value={game.rating} />
          {game.solved ? (
            <Button variant="primary" onClick={next}>
              Next puzzle
            </Button>
          ) : (
            <Button variant="secondary" disabled={!game.yours} onClick={() => (game.hint(), again((n) => n + 1))}>
              Hint
            </Button>
          )}
        </>
      }
      draw={(frame) => {
        game.tick(frame.dt);
        const to = 0.12 - lean.current * 0.14;
        turn.current = calm() ? 0.12 : ease(turn.current, to, frame.dt, 5);
        camera.current = chessCamera(frame.w, frame.h, turn.current);
        drawChess(frame, game, camera.current);
        said(game.solved, game.yours, !!game.slide?.back, game.left);
        return game.busy || (!calm() && turn.current !== to);
      }}
      onPoint={(x) => (lean.current = camera.current ? (x / camera.current.x - 1) / 2 : 0)}
      onPress={(x, y) => {
        const at = camera.current && squareAt(game, camera.current, x, y);
        if (at === null) return;
        if (game.click(at) === "solved") {
          kept.solved[level]++;
          keep();
        }
      }}
      onKey={(e) => {
        if (e.key === "Enter" && game.solved) next();
      }}
    />
  );
}

/** Notes a score at the end of a game; says how it compares. */
function ended(id: "typing" | "marbles", score: number): string {
  const best = kept.best[id];
  return score > best ? "A new best" : `Best ${best.toLocaleString()}`;
}

function TypingGame(props: GameProps) {
  const [game, setGame] = useState(() => typingGame());
  game.hear = play;
  const [end, setEnd] = useState<string | null>(null);
  const said = useSaid();
  const over = game.over;
  const again = () => {
    setGame(typingGame(true));
    setEnd(null);
  };
  useEffect(() => {
    if (!over) return;
    setEnd(ended("typing", game.score));
    kept.best.typing = Math.max(kept.best.typing, game.score);
    keep();
  }, [over, game]);
  return (
    <Stage
      {...props}
      id="typing"
      name="Typing"
      status={
        <>
          <Figure label="Score" value={game.score.toLocaleString()} />
          <Figure label="WPM" value={game.wpm} />
          <Figure label="Lives" value={game.lives} />
        </>
      }
      end={over && <End title={`${game.score.toLocaleString()} at ${game.wpm} wpm`} detail={end ?? ""} onAgain={again} />}
      draw={(frame, playing) => {
        if (playing) game.tick(frame.dt);
        drawTyping(frame, game, 0.12);
        said(game.score, game.wpm, game.lives, game.over);
        return playing && !game.over;
      }}
      onKey={(e) => {
        if (game.over) e.key === "Enter" && again();
        else if (e.key === "Backspace") game.release();
        else if (e.key.length === 1) game.type(e.key);
      }}
    />
  );
}

function MarblesGame(props: GameProps) {
  const [game, setGame] = useState(() => marblesGame());
  game.hear = play;
  const [end, setEnd] = useState<string | null>(null);
  const said = useSaid();
  const camera = useRef<Camera | null>(null);
  const over = game.over;
  const again = () => {
    setGame(marblesGame(true));
    setEnd(null);
  };
  useEffect(() => {
    if (!over) return;
    setEnd(ended("marbles", game.score));
    kept.best.marbles = Math.max(kept.best.marbles, game.score);
    keep();
  }, [over, game]);
  return (
    <Stage
      {...props}
      id="marbles"
      name="Marbles"
      status={
        <>
          <Figure label="Level" value={game.level} />
          <Figure label="Score" value={game.score.toLocaleString()} />
          <Figure label="Left" value={game.chain.length} />
        </>
      }
      end={over && <End title={`${game.score.toLocaleString()} on level ${game.level}`} detail={end ?? ""} onAgain={again} />}
      draw={(frame, playing) => {
        if (playing) game.tick(frame.dt);
        camera.current = marblesCamera(frame.w, frame.h, 0);
        drawMarbles(frame, game, camera.current);
        said(game.score, game.level, game.chain.length, game.over);
        return playing && !game.over;
      }}
      onPoint={(x, y) => {
        if (!camera.current || game.over) return;
        const [fx, fy] = camera.current.floor(x, y);
        game.aim = Math.atan2(fy, fx);
      }}
      onPress={(_x, _y, e) => (e.button === 2 ? game.swap() : game.shoot())}
      onKey={(e) => {
        if (game.over) e.key === "Enter" && again();
        else if (e.key === " ") game.swap();
      }}
    />
  );
}
