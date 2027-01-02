// Folders a test starts from: a small Cargo project under git with one
// uncommitted change (as the old suite's), and a settings folder that opens
// it with the stand-in agent.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { MOCK_AGENT } from "./app.ts";

export const COMMITTED_MAIN = 'mod util;\n\nfn main() {\n\tlet total = util::twice(21);\n\tlet unused = util::twice(1);\n\tlet café = total + 1;\n\tprintln!("{total} {café}");\n}\n';
/** The working copy: `unused` removed, `again` added. */
export const MAIN = 'mod util;\n\nfn main() {\n\tlet total = util::twice(21);\n\tlet café = total + 1;\n\tlet again = util::twice(total);\n\tprintln!("{total} {café} {again}");\n}\n';
export const UTIL = "/// Doubles a number.\npub fn twice(x: i32) -> i32 {\n    x * 2\n}\n";

export function sh(dir: string, ...args: string[]): string {
  return execFileSync(args[0], args.slice(1), { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export function git(dir: string, ...args: string[]): string {
  return sh(dir, "git", "-c", "user.name=t", "-c", "user.email=t@t", ...args);
}

export function write(file: string, text: string | Uint8Array) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

export const read = (file: string) => fs.readFileSync(file, "utf8");
export const exists = (file: string) => fs.existsSync(file);

/** Whether a program is on the PATH: tests that need one skip without it. */
export function onPath(program: string): boolean {
  try {
    execFileSync("which", [program], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

/** A folder of its own for one test (or one file's tests), by its real path:
 *  macOS reaches the temporary folder through a symlink, and git and the
 *  language servers report the real one. */
export function tempDir(name = "t"): string {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `chat-e2e-${name}-`)));
}

/** A git repository at `dir` holding `files`, committed once. */
export function repo(dir: string, files: Record<string, string | Uint8Array>): string {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) write(path.join(dir, name), text);
  sh(dir, "git", "init", "-q", "-b", "main");
  // Its own committer, so merges the app makes don't need one set up on the machine.
  sh(dir, "git", "config", "user.name", "t");
  sh(dir, "git", "config", "user.email", "t@t");
  sh(dir, "git", "config", "commit.gpgsign", "false");
  sh(dir, "git", "add", ".");
  git(dir, "commit", "-qm", "init");
  return fs.realpathSync(dir);
}

/** The demo project: committed once, then `src/main.rs` edited. */
export function demo(base: string, name = "demo"): string {
  const project = repo(path.join(base, name), {
    "Cargo.toml": `[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2021"\n`,
    "src/main.rs": COMMITTED_MAIN,
    "src/util.rs": UTIL,
    "notes.go": "package main\n\nfunc main() {}\n",
  });
  write(path.join(project, "src/main.rs"), MAIN);
  return project;
}

/** Settings that open `projects` with the stand-in agent; `more` is merged in. */
export function configFor(base: string, projects: string[], more: Record<string, unknown> = {}): string {
  const config = path.join(base, "config");
  fs.mkdirSync(config, { recursive: true });
  const settings = {
    projects,
    agents: [{ name: "Mock", command: "python3", args: [MOCK_AGENT] }],
    notifications: false,
    missions: false,
    // Off unless a test asks: opening a file otherwise starts its server, or downloads one.
    language_servers: serversOff(),
    ...more,
  };
  fs.writeFileSync(path.join(config, "settings.json"), JSON.stringify(settings));
  return config;
}

export function settings(config: string): any {
  return JSON.parse(read(path.join(config, "settings.json")));
}

/** Remove a test's folders; what the app still holds open is left for the OS. */
export function cleanup(dir: string) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // Still in use.
  }
}

/** The language servers the app knows out of the box (crates/core/src/lsp/registry.rs). */
const LANGUAGE_SERVERS = [
  "rust-analyzer", "typescript-language-server", "vscode-json-language-server", "vscode-css-language-server", "vscode-html-language-server", "gopls",
  "basedpyright", "pyright", "clangd", "yaml-language-server", "taplo", "sourcekit-lsp", "terraform-ls", "prisma-language-server", "marksman", "astro-ls", "lemminx",
];

/** A `language_servers` setting that turns the default servers off, but those in
 *  `keep`: opening a file otherwise starts its server, and downloads one that
 *  isn't installed (marksman for a README, gopls for a .go file) into the
 *  test's settings folder. Use as `start({ settings: { language_servers: serversOff() } })`. */
export function serversOff(keep: string[] = []): unknown[] {
  return LANGUAGE_SERVERS.filter((name) => !keep.includes(name)).map((name) => ({ name, command: name, languages: [], disabled: true }));
}
