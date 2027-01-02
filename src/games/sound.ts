// The games' sounds, made as they're played: short tones and taps of filtered
// noise, kept quiet. The audio device is let go of soon after the last one.
import { keep, kept } from "./store";

export type Sound = "insert" | "key" | "slip" | "word" | "landed" | "move" | "take" | "wrong" | "solved" | "shoot" | "hit" | "pop" | "swap" | "level" | "over";

let audio: AudioContext | null = null;
let out: GainNode | null = null;
let noise: AudioBuffer | null = null;
let rest = 0;

function device(): AudioContext | null {
  if (typeof AudioContext === "undefined") return null;
  if (!audio) {
    audio = new AudioContext();
    out = audio.createGain();
    out.gain.value = 0.35;
    out.connect(audio.destination);
    noise = audio.createBuffer(1, audio.sampleRate * 0.3, audio.sampleRate);
    const data = noise.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  if (audio.state === "suspended") void audio.resume().catch(() => {});
  clearTimeout(rest);
  rest = window.setTimeout(() => void audio?.suspend().catch(() => {}), 3000);
  return audio;
}

/** A gain that jumps to `loud` and dies away over `length` seconds. */
function fade(a: AudioContext, at: number, loud: number, length: number): GainNode {
  const gain = a.createGain();
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(loud, at + 0.004);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
  gain.connect(out!);
  return gain;
}

/** A note, sliding to `to` if given. */
function tone(a: AudioContext, after: number, hz: number, length: number, loud: number, to = hz, type: OscillatorType = "triangle") {
  const at = a.currentTime + after;
  const osc = a.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(hz, at);
  osc.frequency.exponentialRampToValueAtTime(to, at + length);
  osc.connect(fade(a, at, loud, length));
  osc.start(at);
  osc.stop(at + length + 0.02);
}

/** A tap: noise through a band around `hz`. */
function tap(a: AudioContext, after: number, hz: number, length: number, loud: number) {
  const at = a.currentTime + after;
  const source = a.createBufferSource();
  source.buffer = noise;
  const band = a.createBiquadFilter();
  band.type = "bandpass";
  band.frequency.value = hz;
  band.Q.value = 1.2;
  source.connect(band).connect(fade(a, at, loud, length));
  source.start(at, Math.random() * 0.1);
  source.stop(at + length + 0.02);
}

const SOUNDS: Record<Sound, (a: AudioContext, step: number) => void> = {
  // A cartridge going home: a slide, then a clunk.
  insert(a) {
    tap(a, 0, 1800, 0.12, 0.12);
    tap(a, 0.3, 700, 0.09, 0.9);
    tone(a, 0.3, 130, 0.14, 0.6, 70);
  },
  // Never quite the same twice, as keys are.
  key(a) {
    tap(a, 0, 2300 + Math.random() * 700, 0.035, 0.55);
    tone(a, 0, 210 + Math.random() * 30, 0.03, 0.12);
  },
  slip: (a) => tone(a, 0, 150, 0.08, 0.3, 110),
  word(a, streak) {
    const hz = 523 * 2 ** (Math.min(streak, 12) / 12);
    tone(a, 0, hz, 0.1, 0.25);
    tone(a, 0.06, hz * 1.5, 0.16, 0.25);
  },
  landed(a) {
    tap(a, 0, 260, 0.2, 0.9);
    tone(a, 0, 120, 0.25, 0.5, 55);
  },
  // Wood on wood.
  move(a) {
    tap(a, 0, 950, 0.05, 0.9);
    tone(a, 0, 240, 0.06, 0.35, 170);
  },
  take(a) {
    tap(a, 0, 1500, 0.04, 0.8);
    tap(a, 0.05, 800, 0.07, 1);
    tone(a, 0.05, 200, 0.08, 0.4, 130);
  },
  wrong(a) {
    tone(a, 0, 220, 0.12, 0.3);
    tone(a, 0.12, 175, 0.2, 0.3);
  },
  solved: (a) => [523, 659, 784, 1047].forEach((hz, i) => tone(a, 0.08 + i * 0.08, hz, 0.3, 0.25)),
  shoot: (a) => tone(a, 0, 420, 0.1, 0.25, 180),
  hit: (a) => tone(a, 0, 1400 + Math.random() * 200, 0.05, 0.25, 1100, "sine"),
  // Higher for each run that follows from the last.
  pop: (a, chained) => [0, 4, 7].forEach((n, i) => tone(a, i * 0.045, 440 * 2 ** ((n + (chained - 1) * 3) / 12), 0.13, 0.28, undefined, "sine")),
  swap: (a) => tone(a, 0, 600, 0.05, 0.15, 800, "sine"),
  level: (a) => [392, 523, 659, 784].forEach((hz, i) => tone(a, i * 0.09, hz, 0.22, 0.25)),
  over: (a) => [392, 330, 262, 196].forEach((hz, i) => tone(a, i * 0.14, hz, 0.28, 0.28)),
};

/** Plays a sound, unless they're off; `step` raises the ones that build up. */
export function play(sound: Sound, step = 1) {
  if (!kept.sound) return;
  const a = device();
  if (a) SOUNDS[sound](a, step);
}

export function setSound(on: boolean) {
  kept.sound = on;
  keep();
}
