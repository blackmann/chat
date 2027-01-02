// The typing game: words fall, faster as you go, and are typed before they
// land. Three landings end it. Plain fields throughout, so a game can be put
// away as JSON and picked up again.

const WORDS =
  "const await return match struct yield import async null impl static export switch typeof catch extends while enum trait public lambda defer select where commit rebase merge render effect buffer cursor daemon fetch global handle index join kernel loop mutex node object parse queue regex schema thread union vector widget xor zip branch cache deploy event filter guard hash inline json key lint module nonce owner patch query route socket token unwrap value worker layout border margin signal stream string number boolean function interface namespace constructor prototype iterator generator middleware dependency repository breakpoint checkout".split(
    " ",
  );

export const LIVES = 3;
/** How far across each lane's words are centred. */
const LANES = [0.14, 0.32, 0.5, 0.68, 0.86];

export interface Word {
  text: string;
  typed: number;
  lane: number;
  /** How far it has fallen: 0 at the top, 1 landed. */
  y: number;
}

const silent = () => {};

export class Typing {
  /** Told of what happens as it does. */
  hear: (what: "key" | "slip" | "word" | "landed" | "over", streak?: number) => void = silent;
  words: Word[] = [];
  score = 0;
  streak = 0;
  lives = LIVES;
  /** Seconds played. */
  time = 0;
  letters = 0;
  cleared = 0;
  /** When each key was last pressed, for its glow, and when a word last landed. */
  keys: Record<string, number> = {};
  landed = -9;
  private spawnAt = 0;

  static from(saved: object): Typing {
    return Object.assign(new Typing(), saved);
  }

  get over(): boolean {
    return this.lives <= 0;
  }
  get speed(): number {
    return Math.min(0.17, 0.055 + this.cleared * 0.0013);
  }
  get wpm(): number {
    return this.time < 2 ? 0 : Math.round(this.letters / 5 / (this.time / 60));
  }
  get target(): Word | undefined {
    return this.words.find((w) => w.typed > 0);
  }
  /** Sets off a word in a lane that's clear: short ones to begin with, longer as you go. */
  private spawn(random: () => number) {
    const firsts = new Set(this.words.map((w) => w.text[0]));
    const longest = 5 + Math.floor(this.cleared / 8);
    const choice = WORDS.filter((w) => w.length <= longest && !firsts.has(w[0]));
    const high = new Set(this.words.filter((w) => w.y < 0.3).map((w) => w.lane));
    const lanes = LANES.map((_, i) => i).filter((i) => !high.has(i));
    if (!choice.length || !lanes.length) return;
    this.words.push({ text: choice[Math.floor(random() * choice.length)], typed: 0, lane: lanes[Math.floor(random() * lanes.length)], y: 0 });
  }

  tick(dt: number, random = Math.random) {
    if (this.over) return;
    this.time += dt;
    for (const w of this.words) w.y += dt * this.speed;
    const landed = this.words.filter((w) => w.y >= 1).length;
    if (landed) {
      this.words = this.words.filter((w) => w.y < 1);
      this.lives = Math.max(0, this.lives - landed);
      this.streak = 0;
      this.landed = this.time;
      this.hear(this.over ? "over" : "landed");
    }
    if (this.time >= this.spawnAt || !this.words.length) {
      this.spawn(random);
      this.spawnAt = this.time + Math.max(0.9, 2.3 - this.cleared * 0.02);
    }
  }

  /** A letter typed: on with the word begun, or the lowest one it starts. */
  type(key: string) {
    if (this.over) return;
    const ch = key.toLowerCase();
    this.keys[ch] = this.time;
    const word = this.target ?? [...this.words].sort((a, b) => b.y - a.y).find((w) => w.text[0] === ch);
    if (!word || word.text[word.typed] !== ch) {
      this.streak = 0;
      this.hear("slip");
      return;
    }
    word.typed++;
    this.letters++;
    this.hear("key");
    if (word.typed < word.text.length) return;
    this.words.splice(this.words.indexOf(word), 1);
    this.streak++;
    this.cleared++;
    this.hear("word", this.streak);
    this.score += word.text.length * 10 + Math.min(10, this.streak - 1) * 5;
  }

  /** Lets go of the word begun, to start on another. */
  release() {
    if (this.target) this.target.typed = 0;
  }

  /** How lit a key is, 1 just pressed to 0. */
  lit(key: string): number {
    const at = this.keys[key];
    return at === undefined ? 0 : Math.max(0, 1 - (this.time - at) / 0.4);
  }
}

/** A word's middle across the stage, 0 to 1. */
export const laneAt = (lane: number) => LANES[lane];
