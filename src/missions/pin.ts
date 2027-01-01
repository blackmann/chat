// The PIN card's motion, worked out apart from drawing it (missions.rs):
// digits spun in on reels when a mission's accepted, and a missed PIN's wrong
// digits counting up to the right ones. Where a reel is comes from the clock,
// so the card can close and reopen mid-roll.

/** The cells a PIN shows in; PINs sit in the middle of them (chat-core's SLOTS). */
export const SLOTS = 8;
export const TRIES = 2;
export const CELL_H = 40;
/** How long a wrong answer shakes before the cells clear for another try. */
export const SHAKE_MS = 380;
/** After the shake, before a missed PIN's digits start rolling right. */
export const FIX_DELAY_MS = 450;

/** How long digit `i` takes to roll in, from the moment the mission's accepted. */
export const rollMs = (i: number) => 420 + i * 90;

/** Eases out hard, so a reel slows into place. */
export const easeOut = (t: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, t)), 4);

/** Where the PIN's cells start among the slots: centred. */
export const lead = (len: number) => Math.floor((SLOTS - Math.min(len, SLOTS)) / 2);

export type Tone = "quiet" | "text" | "red";

/** The glyphs digit `i` of mission `id`'s PIN spins through: a slash, a few
 *  filler digits that are the same every time, then its own. */
export function rollInGlyphs(id: number, pin: string, i: number): [string, Tone][] {
  const spins = 6 + i;
  // The same LCG as missions.rs, in 64 bits.
  const mask = (1n << 64n) - 1n;
  let seed = (BigInt(id) * 31n + BigInt(i) * 7919n) & mask;
  const glyphs: [string, Tone][] = [["/", "quiet"]];
  for (let n = 0; n < spins; n++) {
    seed = (seed * 6364136223846793005n + 1442695040888963407n) & mask;
    glyphs.push([String((seed >> 33n) % 10n), "text"]);
  }
  glyphs.push([pin[i], "text"]);
  return glyphs;
}

/** How far a rolling-in reel has come, in cells, `elapsed` ms after acceptance. */
export function rollInOffset(glyphs: number, i: number, elapsed: number): number {
  return easeOut(elapsed / rollMs(i)) * (glyphs - 1);
}

/** A wrong digit's way to the right one, counting up: at least three steps,
 *  so it reads as a roll. Its first glyph is the wrong one, in red. */
export function fixGlyphs(given: string, want: string): [string, Tone][] {
  const from = Number(given) || 0;
  const to = Number(want) || 0;
  let steps = (to + 10 - from) % 10;
  if (steps < 3) steps += 10;
  const glyphs: [string, Tone][] = [[String(from), "red"]];
  for (let k = 1; k <= steps; k++) glyphs.push([String((from + k) % 10), "text"]);
  return glyphs;
}

/** Timing for digit `i`'s fix: when it starts and how long it rolls. */
export function fixTiming(i: number, steps: number) {
  const delay = FIX_DELAY_MS + i * 70;
  const duration = 500 + steps * 25;
  return { delay, duration, total: delay + duration };
}

/** A fix at `ms` since the miss: how far it's rolled (cells) and how red it still is. */
export function fixFrame(i: number, steps: number, ms: number): { offset: number; tint: number } {
  const { delay, duration } = fixTiming(i, steps);
  const p = easeOut((ms - delay) / duration);
  // Red through the shake and the first of the roll, then fading out.
  const tint = (1 - Math.min(1, Math.max(0, (ms - delay - duration * 0.4) / (duration * 0.6)))) * 0.18;
  return { offset: p * steps, tint };
}

/** The shake's sideways offset at `t` (0–1) of it. */
export const shakeAt = (t: number) => Math.sin(t * Math.PI * 5) * 7 * (1 - t);

/** What the card's title says for a phase. */
export function heading(phase: Phase, len: number): [string, string] {
  switch (phase.kind) {
    case "offered":
    case "showing":
      return ["Memorize", `${len}-digit PIN`];
    case "waiting":
      return ["Memorize", "hidden"];
    case "recall":
      return ["Enter PIN", "type the digits"];
    case "done":
      return phase.solved ? ["Correct", "streak +1"] : ["Missed", "streak reset"];
  }
}

/** A mission's phase, as chat-core sends it. */
export type Phase =
  | { kind: "offered" }
  | { kind: "showing"; since: number; until: number }
  | { kind: "waiting"; turns_left: number }
  | { kind: "recall"; tries: number }
  | { kind: "done"; solved: boolean };

export interface Mission {
  id: number;
  pin: string;
  phase: Phase;
  wait_turns: number;
  guess: string | null;
  created_at: number;
  ended_at: number | null;
}

export interface MissionsView {
  on: boolean;
  active: Mission | null;
  streak: number;
}
