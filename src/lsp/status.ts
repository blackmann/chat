// How a server's state reads: in a file's header (lsp.rs's `lsp_badge`) and
// in the rail's servers menu (servers.rs's `status_line`).
import type { ServerView } from "./ipc";

export interface Badge {
  text: string;
  /** Something's wrong: drawn as a warning. */
  warn: boolean;
  tooltip: string | null;
}

export function badge(s: ServerView): Badge {
  const name = s.name;
  switch (s.status.kind) {
    case "installing":
      return { text: `${name} installing…`, warn: false, tooltip: "Installing it for you, on first use. Its output is in the ⚡ menu's logs." };
    case "starting":
      return { text: `${name} starting…`, warn: false, tooltip: null };
    case "ready":
      return s.busy ? { text: `${name} · ${s.busy}`, warn: false, tooltip: null } : { text: name, warn: false, tooltip: `${name} is running in ${s.root}` };
    case "not_found": {
      const tooltip =
        s.note && s.hint
          ? `${s.note} Or install it yourself: ${s.hint}`
          : s.note
            ? s.note
            : s.hint
              ? `Install it to go to definitions here: ${s.hint}`
              : `\`${s.command}\` isn't on your PATH.`;
      return { text: `${name} not found`, warn: true, tooltip };
    }
    case "failed":
      return { text: `${name} crashed`, warn: true, tooltip: s.status.value };
    case "stopped":
      return { text: `${name} stopped`, warn: false, tooltip: "Restart it from the ⚡ menu in the project rail." };
  }
}

export interface StatusLine {
  /** The dot's colour, a CSS value. */
  dot: string;
  text: string;
  more: string | null;
}

/** Bytes as megabytes, or gigabytes past a thousand of them. */
export function bytes(n: number): string {
  const mb = n / (1024 * 1024);
  return mb >= 1000 ? `${(mb / 1024).toFixed(1)} GB` : `${mb.toFixed(1)} MB`;
}

export function statusLine(s: ServerView): StatusLine {
  const memory = s.memory != null ? ` — ${bytes(s.memory)}` : "";
  switch (s.status.kind) {
    case "installing":
      return { dot: "var(--blue)", text: "Installing…", more: null };
    case "starting":
      return { dot: "var(--blue)", text: "Starting…", more: null };
    case "ready":
      return s.busy ? { dot: "var(--blue)", text: `${s.busy}${memory}`, more: null } : { dot: "var(--green)", text: `Running${memory}`, more: null };
    case "not_found": {
      const more = s.note && s.hint ? `${s.note} Or: ${s.hint}` : s.note ? s.note : s.hint ? s.hint : `\`${s.command}\` isn't on your PATH.`;
      return { dot: "var(--amber)", text: "Not installed", more };
    }
    case "failed":
      return { dot: "var(--red)", text: "Crashed", more: [...s.status.value].slice(0, 200).join("") };
    case "stopped":
      return { dot: "var(--quiet)", text: "Stopped", more: null };
  }
}

/** The rail's bolt: amber when one is missing or has crashed, blue while one works. */
export function boltTint(servers: ServerView[]): string {
  if (servers.some((s) => s.status.kind === "not_found" || s.status.kind === "failed")) return "var(--amber)";
  const busy = servers.some((s) => s.status.kind === "installing" || s.status.kind === "starting" || (s.status.kind === "ready" && s.busy));
  return busy ? "var(--blue)" : "var(--muted)";
}

export const running = (s: ServerView) => s.status.kind === "starting" || s.status.kind === "ready";
