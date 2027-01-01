// For writing tests: start the app on a demo project and keep it up.
//   node e2e/dev/up.ts [name]      then     node e2e/dev/poke.ts [name] '<js>'
// Stop it with SIGTERM (or `node e2e/dev/poke.ts [name] '!quit'`).
import fs from "node:fs";
import { App } from "../harness/app.ts";
import { configFor, demo, tempDir } from "../harness/fixture.ts";

const name = process.argv[2] ?? "dev";
const base = tempDir(name);
const project = demo(base);
const app = await App.launch({ config: configFor(base, [project]) });
fs.writeFileSync(`/tmp/chat-e2e-dev-${name}.json`, JSON.stringify({ socket: app.socket, base, project, config: `${base}/config`, pid: app.proc!.pid }));
console.log(`up: ${base}`);
process.on("SIGTERM", () => void app.quit().then(() => process.exit(0)));
app.proc!.once("exit", () => process.exit(0));
setInterval(() => {}, 1000);
