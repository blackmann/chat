// Builds what the suite drives: the interface into e2e/.dist, and a debug
// build of the app with it inside (so no dev server is needed) in target/e2e,
// apart from `tauri dev`'s target so neither rebuilds the other's.
// A debug build, as the debug socket only exists there.
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const run = (command, args, env = {}) => execFileSync(command, args, { cwd: root, stdio: "inherit", env: { ...process.env, ...env } });

run("pnpm", ["exec", "vite", "build", "--outDir", "e2e/.dist", "--emptyOutDir", "--logLevel", "warn"]);
run(
  "pnpm",
  ["exec", "tauri", "build", "--debug", "--no-bundle", "-c", JSON.stringify({ build: { frontendDist: "../e2e/.dist", beforeBuildCommand: "" } })],
  { CARGO_TARGET_DIR: path.join(root, "target/e2e") },
);
