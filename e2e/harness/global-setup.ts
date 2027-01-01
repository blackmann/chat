// Before any test: the app must be built (`pnpm test:e2e` does it first;
// `CHAT_E2E_BUILD=0 pnpm exec vitest run -c e2e/vitest.config.ts` reuses the last build).
import fs from "node:fs";
import { BINARY } from "./app.ts";

export default function setup() {
  if (!fs.existsSync(BINARY)) throw new Error(`no app at ${BINARY}: run \`node e2e/build.mjs\` first`);
}
