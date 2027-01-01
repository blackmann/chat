// The chat: typing, a turn with its permission, questions.
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { COMPOSER, allow, read, send, settled, start, threadsOf, type Started } from "./harness/index.ts";

describe("a turn", () => {
  let s: Started;
  beforeAll(async () => {
    s = await start({ name: "chat" });
  });
  afterAll(() => s?.stop());

  // Old: typing_fills_the_composer
  test("typing with nothing focused starts the message in the composer", async () => {
    const { page } = s;
    await page.eval(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.key("h", "body");
    expect(await page.eval((e2e, c) => e2e.cmText(c), COMPOSER)).toBe("h");
    await page.eval((e2e, c) => e2e.cmSet(c, ""), COMPOSER);
  });

  test("a message runs a turn that asks before it edits", async () => {
    const { page, project } = s;
    await send(page, "hello there");
    await page.seeText("hello there", ".chat-user");
    await page.see(".chat-permission[data-waiting]");
    expect((await threadsOf(page, project))[0].state).toBe("Waiting");
    await allow(page);
    await page.seeText("the build passes", ".chat-text");
    await settled(page, project);
    expect(await page.text(".thread-row[data-active] .thread-title")).toBe("hello there");
    expect(read(`${s.config}/settings.json`)).toContain("Mock");
  });
});
