import { describe, expect, it } from "vitest";
import { footprint, pointedAt, shelve } from "./cartridge";
import { inCheck, isMate, legalMoves, LEVELS, parseBoard, Puzzle, puzzleAt, square } from "./chess";
import { Marbles, SIZE, TRACK } from "./marbles";
import { PUZZLES } from "./puzzles";
import { LIVES, Typing } from "./typing";

const settle = (p: Puzzle) => {
  for (let i = 0; i < 40; i++) p.tick(0.05);
};

describe("chess", () => {
  it("knows check, mate and what's pinned", () => {
    const backRank = parseBoard("4R1k1/5ppp/8/8/8/8/5PPP/6K1");
    expect(isMate(backRank, false)).toBe(true);
    const luft = parseBoard("4R1k1/5pp1/7p/8/8/8/5PPP/6K1");
    expect([inCheck(luft, false), isMate(luft, false)]).toEqual([true, false]);
    const pinned = parseBoard("4r1k1/8/8/8/8/8/4N3/4K3");
    expect(legalMoves(pinned, square("e2"))).toEqual([]);
  });

  it("has puzzles whose every move is legal and whose last is mate", () => {
    for (const level of LEVELS) {
      expect(new Set(PUZZLES[level]).size).toBe(100);
      PUZZLES[level].forEach((line, n) => {
        const p = puzzleAt(level, n);
        settle(p);
        expect(p.left, line).toBe({ easy: 1, medium: 2, hard: 3 }[level]);
        while (!p.solved) {
          const [from, to] = p.moves[p.step];
          expect(p.yours, line).toBe(true);
          p.click(from);
          expect(p.targets(), line).toContain(to);
          expect(["right", "solved"], line).toContain(p.click(to));
          settle(p);
        }
        expect(p.step, line).toBe(p.moves.length);
      });
    }
  });

  it("sends a wrong move back and counts it", () => {
    const p = puzzleAt("medium", 0);
    expect(p.click(p.moves[1][0])).toBe(null);
    settle(p);
    const board = p.board.join();
    const [from, right] = p.moves[1];
    const wrong = legalMoves(p.board, from).find((to) => to !== right);
    const other = p.board.findIndex((piece, i) => piece && i !== from && piece < "a" === p.white && legalMoves(p.board, i).length > 0);
    p.click(wrong === undefined ? other : from);
    expect(p.click(wrong ?? legalMoves(p.board, other)[0])).toBe("wrong");
    settle(p);
    expect([p.board.join(), p.misses, p.yours]).toEqual([board, 1, true]);
  });
});

describe("the shelf", () => {
  const states = [null, 0, 1, 2];
  it("parts around the one that's out, which none overlaps", () => {
    for (const out of [0, 1, 2])
      for (let i = 0; i < 3; i++) {
        if (i === out) continue;
        const [left, width] = footprint(3, out, i);
        const [l, w] = footprint(3, out, out);
        expect(left >= l + w || left + width <= l).toBe(true);
      }
    expect(shelve(3, null).map(Math.round)).toEqual([-62, 0, 62]);
  });
  it("settles at once wherever the pointer rests", () => {
    for (const from of states)
      for (let x = -260; x <= 260; x++) {
        const at = pointedAt(3, from, x);
        expect(pointedAt(3, at, x), `${from} at ${x}`).toBe(at);
      }
  });
});

describe("typing", () => {
  it("clears a word typed through, and breaks the streak on a slip", () => {
    const g = new Typing();
    g.words = [{ text: "await", typed: 0, lane: 0, y: 0.1 }, { text: "merge", typed: 0, lane: 1, y: 0.5 }];
    for (const c of "merge") g.type(c);
    expect([g.words.map((w) => w.text), g.score, g.streak]).toEqual([["await"], 50, 1]);
    g.type("z");
    expect([g.streak, g.score]).toEqual([0, 50]);
  });
  it("ends after three landings, and comes back from JSON as it was", () => {
    const g = new Typing();
    g.tick(0.1, () => 0.5);
    expect(g.words.length).toBe(1);
    const back = Typing.from(JSON.parse(JSON.stringify(g)));
    expect(back).toEqual(g);
    let n = 0;
    while (!g.over && n++ < 5000) g.tick(0.05, () => 0.5);
    expect([g.over, g.lives, LIVES]).toEqual([true, 0, 3]);
  });
});

describe("marbles", () => {
  const game = (colours: number[]) => {
    const g = new Marbles(() => 0.5);
    g.chain = colours.map((c) => ({ c, off: 0 }));
    g.head = 2;
    return g;
  };
  it("clears a run of three, then the ends that meet", () => {
    const g = game([1, 0, 0, 2, 2, 0, 1]);
    g.insert(4, 2);
    expect(g.chain.map((m) => m.c)).toEqual([1, 1]);
    expect(g.score).toBe(30 + 60);
  });
  it("keeps every marble where it was as the chain opens and closes", () => {
    const g = game([0, 1, 2, 3]);
    const before = g.chain.map((_, i) => g.at(i));
    g.insert(2, 4);
    const after = g.chain.map((_, i) => g.at(i));
    expect([after[0], after[1], after[3], after[4]].map((v) => v.toFixed(6))).toEqual([...before.slice(0, 2), ...before.slice(2)].map((v) => v.toFixed(6)));
  });
  it("hits the chain when shot at it, never starts with a run, and ends at the well", () => {
    const g = new Marbles();
    for (let i = 2; i < g.chain.length; i++) expect(g.chain[i].c === g.chain[i - 1].c && g.chain[i].c === g.chain[i - 2].c).toBe(false);
    while (g.head < 2.5) g.tick(0.02);
    const n = g.chain.length;
    g.aim = Math.atan2(-1, 0);
    g.shoot();
    for (let i = 0; i < 60 && g.shot; i++) g.tick(0.016);
    expect(g.chain.length).not.toBe(n);
    g.head = TRACK.length + SIZE;
    g.chain[0].off = 0;
    g.tick(0.016);
    expect(g.over).toBe(true);
  });
  it("goes up a level once the chain is cleared", () => {
    const g = game([1, 1]);
    g.insert(1, 1);
    for (let i = 0; i < 40; i++) g.tick(0.016);
    expect([g.level, g.chain.length > 30]).toEqual([2, true]);
  });
  it("comes back from JSON as it was", () => {
    const g = new Marbles();
    g.tick(0.5);
    const back = Marbles.from(JSON.parse(JSON.stringify(g.save())));
    expect(back.save()).toEqual(g.save());
  });
});
