/* The backend's terminal commands (src-tauri/src/terminal.rs). */
import { Channel, invoke } from "@tauri-apps/api/core";

/** Bytes (small arrays can arrive as numbers), or the shell's end. */
type Chunk = ArrayBuffer | number[] | { exit: number };

export interface Handlers {
  /** What it printed before this view opened it, first. */
  onReplay: (bytes: Uint8Array) => void;
  onOutput: (bytes: Uint8Array) => void;
  onExit: (code: number) => void;
}

function bytesOf(chunk: ArrayBuffer | number[]) {
  return chunk instanceof ArrayBuffer ? new Uint8Array(chunk) : new Uint8Array(chunk);
}

/**
 * Shows shell `id` here, starting it in `cwd` if it isn't running. Output
 * that arrives before the replay of what it printed before is held back, so
 * it comes after.
 */
export async function openTerminal(id: string, cwd: string, size: { cols: number; rows: number }, { onReplay, onOutput, onExit }: Handlers) {
  const output = new Channel<Chunk>();
  let held: Chunk[] | null = [];
  const deliver = (chunk: Chunk) => {
    if (Array.isArray(chunk) || chunk instanceof ArrayBuffer) onOutput(bytesOf(chunk));
    else onExit(chunk.exit);
  };
  output.onmessage = (chunk) => (held ? held.push(chunk) : deliver(chunk));
  try {
    const replay = bytesOf(await invoke<ArrayBuffer | number[]>("terminal_open", { id, cwd, cols: size.cols, rows: size.rows, output }));
    if (replay.length) onReplay(replay);
  } finally {
    const chunks = held;
    held = null;
    chunks.forEach(deliver);
  }
}

const encoder = new TextEncoder();

/** Types into the shell. Strings go as UTF-8; xterm's binary input (some mouse reports) as its byte values. */
export function writeTerminal(id: string, data: string | Uint8Array) {
  const bytes = typeof data === "string" ? encoder.encode(data) : data;
  return invoke("terminal_write", bytes, { headers: { "terminal-id": id } });
}

export function resizeTerminal(id: string, cols: number, rows: number) {
  return invoke("terminal_resize", { id, cols, rows });
}

/** Tells the backend this much output is drawn, so a flood waits for the screen. */
export function ackTerminal(id: string, amount: number) {
  return invoke("terminal_ack", { id, amount });
}

/** Whether closing would interrupt a command. */
export function terminalBusy(id: string) {
  return invoke<boolean>("terminal_busy", { id });
}

export function killTerminal(id: string) {
  return invoke("terminal_kill", { id });
}
