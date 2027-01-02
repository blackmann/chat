// Around the whole run: the app must be built first (`pnpm test:e2e` does it;
// `pnpm test:e2e:run` reuses the last build), and afterwards no app a test
// started is left running, whatever became of the test (a failure, a timeout,
// a worker that was stopped).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BINARY } from "./app.ts";

export default function setup() {
  if (!fs.existsSync(BINARY)) throw new Error(`no app at ${BINARY}: run \`node e2e/build.mjs\` first`);
  const pids = path.join(os.tmpdir(), `chat-e2e-pids-${process.pid}`);
  fs.writeFileSync(pids, "");
  // Workers inherit it, and note each app they start (harness/app.ts).
  process.env.CHAT_E2E_PIDS = pids;
  const sweep = () => {
    let noted: string[] = [];
    try {
      noted = fs.readFileSync(pids, "utf8").split("\n").filter(Boolean);
    } catch {
      return;
    }
    for (const pid of noted) {
      try {
        // Only what's still this build of the app: a pid can have been handed to something else.
        const command = execFileSync("ps", ["-o", "command=", "-p", pid], { encoding: "utf8" });
        if (command.includes(BINARY)) process.kill(Number(pid), "SIGKILL");
      } catch {
        // Gone already.
      }
    }
    fs.rmSync(pids, { force: true });
  };
  process.on("exit", sweep);
  return sweep;
}
