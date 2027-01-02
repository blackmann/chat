// What the games remember: bests and chess progress, games put away, and
// which one each empty thread has open. Kept in the web view's storage: it's
// play, not the user's work, so it stays out of the app's database.
import { puzzleAt, type Level, type Puzzle } from "./chess";
import { Marbles } from "./marbles";
import { Typing } from "./typing";

export type GameId = "chess" | "typing" | "marbles";
export const GAMES: { id: GameId; name: string }[] = [
  { id: "chess", name: "Chess" },
  { id: "typing", name: "Typing" },
  { id: "marbles", name: "Marbles" },
];

interface Kept {
  level: Level;
  sound: boolean;
  /** Puzzles solved per level: also which one is next. */
  solved: Record<Level, number>;
  best: { typing: number; marbles: number };
  typing: object | null;
  marbles: object | null;
}

const KEY = "chat-games";
const fresh = (): Kept => ({ level: "easy", sound: true, solved: { easy: 0, medium: 0, hard: 0 }, best: { typing: 0, marbles: 0 }, typing: null, marbles: null });

function read(): Kept {
  const base = fresh();
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Kept>;
    return { ...base, ...saved, solved: { ...base.solved, ...saved.solved }, best: { ...base.best, ...saved.best } };
  } catch {
    return base;
  }
}

export const kept = read();
export function keep() {
  kept.typing = typing && !typing.over ? { ...typing } : null;
  kept.marbles = marbles && !marbles.over ? marbles.save() : null;
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    // Storage is full or off: the games still play.
  }
}

// The games under way, which outlive the thread they were started in.
let typing: Typing | null = kept.typing && Typing.from(kept.typing);
let marbles: Marbles | null = kept.marbles && Marbles.from(kept.marbles);
const puzzles: Partial<Record<Level, Puzzle>> = {};

export const typingGame = (again = false) => (typing = !typing || again ? new Typing() : typing);
export const marblesGame = (again = false) => (marbles = !marbles || again ? new Marbles() : marbles);
export const puzzle = (level: Level, next = false) => (puzzles[level] = puzzles[level] && !next ? puzzles[level] : puzzleAt(level, kept.solved[level]));

/** There's a game to go on with. */
export const isPaused = (id: GameId) => (id === "typing" ? !!typing && !typing.over && typing.time > 0 : id === "marbles" ? !!marbles && !marbles.over && marbles.time > 0 : false);

/** The game each empty thread has open, for as long as the app runs. */
export const openIn = new Map<number, GameId>();
