// For writing tests: run JavaScript in the app `up.ts` started.
//   node e2e/dev/poke.ts <name> '<function body, with `e2e` the page library>' [webview label]
//   node e2e/dev/poke.ts <name> '!windows' | '!menu <item> [window]' | '!quit'
// A body that returns a promise is waited for.
import fs from "node:fs";
import net from "node:net";
import { pageLib } from "../harness/page.ts";

const [name, body, label = "ui"] = process.argv.slice(2);
const { socket } = JSON.parse(fs.readFileSync(`/tmp/chat-e2e-dev-${name}.json`, "utf8"));
const raw = (first: string, script: string) =>
  new Promise<string>((resolve, reject) => {
    const stream = net.connect(socket);
    const chunks: Buffer[] = [];
    stream.on("data", (d) => chunks.push(d));
    stream.on("end", () => resolve(Buffer.concat(chunks).toString()));
    stream.on("error", reject);
    // Ended a tick after the write: see `App.raw`.
    stream.on("connect", () => stream.write(`${first}\n${script}`, () => setTimeout(() => stream.end(), 0)));
  });
const run = async (code: string) => {
  const script = `(() => { try { if (!window.__e2e) (${pageLib.toString()})(); const e2e = window.__e2e; const v = (() => { ${code} })(); if (v && typeof v.then === "function") { e2e.results.__poke = undefined; v.then((x) => (e2e.results.__poke = { ok: x === undefined ? null : x }), (e) => (e2e.results.__poke = { err: String(e) })); return JSON.stringify({ pending: true }); } return JSON.stringify({ ok: v === undefined ? null : v }); } catch (e) { return JSON.stringify({ err: String((e && e.stack) || e) }); } })()`;
  const outer = JSON.parse(await raw(label, script));
  return typeof outer === "string" && outer.startsWith("{") ? JSON.parse(outer) : { err: outer };
};
if (body.startsWith("!")) {
  console.log(await raw(body, ""));
  process.exit(0);
}
let result = await run(body);
for (let i = 0; result.pending && i < 200; i++) {
  await new Promise((r) => setTimeout(r, 50));
  result = await run("return e2e.results.__poke ? { __done: e2e.results.__poke } : undefined");
  result = result.ok?.__done ?? { pending: true };
}
const value = "err" in result ? `ERROR ${result.err}` : result.ok;
console.log(typeof value === "string" ? value : JSON.stringify(value, null, 1));
