// Chess puzzles: the rules needed to play one (every legal move but castling
// and taking en passant, which no puzzle here turns on), and a puzzle being
// solved. Squares are 0 to 63 from a8 along to h1.
import { PUZZLES, type Level } from "./puzzles";

export type { Level };
export const LEVELS: Level[] = ["easy", "medium", "hard"];

export type Board = string[];
export const isWhite = (piece: string) => piece < "a";
export const square = (name: string) => name.charCodeAt(0) - 97 + (8 - Number(name[1])) * 8;

export function parseBoard(fen: string): Board {
  return [...fen.replaceAll("/", "")].flatMap((c) => (/\d/.test(c) ? Array<string>(Number(c)).fill("") : [c]));
}

const STRAIGHT = [[1, 0], [-1, 0], [0, 1], [0, -1]];
const DIAGONAL = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
const JUMPS = [[1, 2], [2, 1], [-1, 2], [-2, 1], [1, -2], [2, -1], [-1, -2], [-2, -1]];

/** Where the piece on `from` can go, its own king's safety aside. */
function reach(board: Board, from: number): number[] {
  const piece = board[from];
  const white = isWhite(piece);
  const [x, y] = [from % 8, from >> 3];
  const out: number[] = [];
  const at = (dx: number, dy: number) => (x + dx < 0 || x + dx > 7 || y + dy < 0 || y + dy > 7 ? -1 : (y + dy) * 8 + x + dx);
  const ride = (steps: number[][], far = 8) => {
    for (const [dx, dy] of steps)
      for (let n = 1; n <= far; n++) {
        const to = at(dx * n, dy * n);
        if (to < 0 || (board[to] && isWhite(board[to]) === white)) break;
        out.push(to);
        if (board[to]) break;
      }
  };
  switch (piece.toLowerCase()) {
    case "p": {
      const up = white ? -1 : 1;
      const one = at(0, up);
      if (one >= 0 && !board[one]) {
        out.push(one);
        if (y === (white ? 6 : 1) && !board[at(0, up * 2)]) out.push(at(0, up * 2));
      }
      for (const dx of [-1, 1]) {
        const to = at(dx, up);
        if (to >= 0 && board[to] && isWhite(board[to]) !== white) out.push(to);
      }
      break;
    }
    case "n":
      ride(JUMPS, 1);
      break;
    case "b":
      ride(DIAGONAL);
      break;
    case "r":
      ride(STRAIGHT);
      break;
    case "q":
      ride([...STRAIGHT, ...DIAGONAL]);
      break;
    case "k":
      ride([...STRAIGHT, ...DIAGONAL], 1);
  }
  return out;
}

/** The board after a move; a pawn that gets across becomes a queen. */
export function moved(board: Board, from: number, to: number): Board {
  const next = [...board];
  const piece = board[from];
  next[to] = piece === "P" && to < 8 ? "Q" : piece === "p" && to > 55 ? "q" : piece;
  next[from] = "";
  return next;
}

export function inCheck(board: Board, white: boolean): boolean {
  const king = board.indexOf(white ? "K" : "k");
  return board.some((p, i) => p !== "" && isWhite(p) !== white && reach(board, i).includes(king));
}

export function legalMoves(board: Board, from: number): number[] {
  if (!board[from]) return [];
  const white = isWhite(board[from]);
  return reach(board, from).filter((to) => !inCheck(moved(board, from, to), white));
}

export function isMate(board: Board, white: boolean): boolean {
  return inCheck(board, white) && !board.some((p, i) => p !== "" && isWhite(p) === white && legalMoves(board, i).length > 0);
}

export interface Slide {
  from: number;
  to: number;
  /** When it set off, by the puzzle's clock. */
  at: number;
  /** A wrong move: there and back. */
  back?: boolean;
}

/** Seconds a piece takes to slide, the pause before the other side moves, and a wrong move's trip. */
export const SLIDE = 0.3;
const REPLY = 0.55;
export const RETURN = 0.55;

/** A puzzle being solved. The opponent's first move leads into it. */
export class Puzzle {
  board: Board;
  readonly moves: [number, number][];
  readonly rating: number;
  /** Whether you play white. */
  readonly white: boolean;
  step = 0;
  time = 0;
  selected: number | null = null;
  last: [number, number] | null = null;
  slide: Slide | null = null;
  misses = 0;
  /** The piece to move has been shown. */
  hinted = false;
  solved = false;
  private next: number | null = REPLY;
  /** Told of each move as it's made. */
  hear: (what: "move" | "take" | "wrong" | "solved") => void = () => {};

  constructor(line: string) {
    const parts = line.split(" ");
    this.board = parseBoard(parts[0]);
    this.white = parts[1] === "b";
    this.moves = parts.slice(2, -1).map((m) => [square(m.slice(0, 2)), square(m.slice(2, 4))]);
    this.rating = Number(parts[parts.length - 1]);
  }

  /** Yours to move: the other side's reply is in and nothing is on its way back. */
  get yours(): boolean {
    return !this.solved && this.next === null && !this.slide?.back;
  }
  /** Moves left for you to mate in. */
  get left(): number {
    return Math.ceil((this.moves.length - Math.max(1, this.step)) / 2);
  }
  /** Something is moving or about to. */
  get busy(): boolean {
    return this.next !== null || (this.slide !== null && this.time < this.slide.at + RETURN);
  }

  private play(from: number, to: number) {
    this.hear(this.board[to] ? "take" : "move");
    this.board = moved(this.board, from, to);
    this.slide = { from, to, at: this.time };
    this.last = [from, to];
    this.selected = null;
    this.step++;
  }

  tick(dt: number) {
    this.time += dt;
    if (this.slide?.back && this.time >= this.slide.at + RETURN) this.slide = null;
    if (this.next !== null && this.time >= this.next) {
      this.next = null;
      this.play(...this.moves[this.step]);
    }
  }

  targets(): number[] {
    return this.selected === null ? [] : legalMoves(this.board, this.selected);
  }

  /** A square was clicked. */
  click(at: number): "picked" | "right" | "wrong" | "solved" | null {
    if (!this.yours) return null;
    if (this.board[at] && isWhite(this.board[at]) === this.white) {
      this.selected = this.selected === at ? null : at;
      return "picked";
    }
    if (this.selected === null) return null;
    const from = this.selected;
    if (!legalMoves(this.board, from).includes(at)) {
      this.selected = null;
      return null;
    }
    const [f, t] = this.moves[this.step];
    // Any mate will do, as long as it's mate.
    const mate = isMate(moved(this.board, from, at), !this.white);
    if (!mate && (from !== f || at !== t)) {
      this.misses++;
      this.selected = null;
      this.slide = { from, to: at, at: this.time, back: true };
      this.hear("wrong");
      return "wrong";
    }
    this.play(from, at);
    if (mate) {
      this.solved = true;
      this.hear("solved");
      return "solved";
    }
    this.hinted = false;
    this.next = this.time + REPLY;
    return "right";
  }

  /** Picks up the piece to move. */
  hint() {
    if (!this.yours) return;
    this.hinted = true;
    this.selected = this.moves[this.step][0];
  }

  /** Where the piece on `at` is drawn, as [column, row]. */
  place(at: number): [number, number] {
    const s = this.slide;
    const here: [number, number] = [at % 8, at >> 3];
    if (!s || at !== (s.back ? s.from : s.to)) return here;
    const [a, b] = [s.from, s.to].map((q) => [q % 8, q >> 3]);
    const t = Math.min(1, (this.time - s.at) / (s.back ? RETURN : SLIDE));
    const k = s.back ? Math.sin(t * Math.PI) * 0.85 : 1 - (1 - t) ** 3;
    return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
  }
}

/** The `n`th puzzle of a level, starting over after the last. */
export const puzzleAt = (level: Level, n: number) => new Puzzle(PUZZLES[level][n % PUZZLES[level].length]);
