import { describe, expect, it } from "vitest";
import { annotationNote } from "../markdown/links";
import { annotationChip, elementName, shortSelector, type Annotation } from "./chips";

const annotation = (over: Partial<Annotation> = {}): Annotation => ({
  id: 3,
  comment: "Make this bigger\nand bluer",
  selector: "main > section.hero > button.cta:nth-of-type(2)",
  html: '<button class="cta">Sign up</button>',
  text: "Sign up",
  styles: { "font-size": "20px", margin: "0px", color: "rgb(255, 255, 255)" },
  source: "src/Hero.tsx:42",
  rect: { x: 40, y: 300, width: 120, height: 48 },
  viewport: { width: 800, height: 600 },
  url: "http://localhost:3000/",
  title: "Home",
  screen: null,
  send: false,
  scope: null,
  ...over,
});

describe("annotation chips", () => {
  it("name elements as people would", () => {
    const named = (selector: string, html: string, text: string) => elementName(annotation({ selector, html, text }));
    expect(named("main > h1.title", '<h1 class="title">Verify</h1>', "  Verify\n your   account ")).toBe("Verify your account");
    expect(named("p", "<p>x</p>", "A sentence much longer than any chip should be")).toBe("A sentence much longer t…");
    expect(named("form > input.email", '<input class="email" placeholder="you@work.com">', "")).toBe("you@work.com");
    expect(named("div > img", '<img alt="Tom &amp; Jerry" src="a.png">', "")).toBe("Tom & Jerry");
    expect(named("header > svg.logo", '<svg class="logo"></svg>', "")).toBe("icon");
    expect(named("main > div.card:nth-of-type(2)", '<div class="card"></div>', "")).toBe("div.card");
    expect(elementName(annotation({ scope: "area" }))).toBe("Area");
    expect(annotationChip({ annotation: annotation({ scope: "area" }), image: null, n: 1 }, null).sent).toContain("dragged out");
    const screen = { canvas: "C", artboard: "a", name: "Login", file: "login.html" };
    expect(elementName(annotation({ scope: "screen", screen }))).toBe("Login screen");
  });

  it("send what the agent needs", () => {
    expect(shortSelector("main > section.hero > button.cta:nth-of-type(2)")).toBe("button.cta");
    const image = "/Users/a/Library/Application Support/Chat/images/ab.png";
    const chip = annotationChip({ annotation: annotation(), image, n: 2 }, null);
    expect(chip.label).toBe("2 Sign up");
    expect(chip.reference).toBe("Annotation 2 on button.cta — Make this bigger and bluer");
    expect(annotationNote(chip.reference)).toBe("Make this bigger and bluer");
    expect(chip.image).toBe(image);
    for (const part of [
      "Annotation 2 on http://localhost:3000/ (“Home”)",
      "> Make this bigger\n> and bluer",
      "Element: `main > section.hero > button.cta:nth-of-type(2)`",
      "Source: src/Hero.tsx:42",
      "Box: 120×48 at (40, 300) in a 800×600 viewport",
      "Styles: color: rgb(255, 255, 255); font-size: 20px",
      '```html\n<button class="cta">Sign up</button>\n```',
      "How it looks: @/Users/a/Library/Application Support/Chat/images/ab.png",
    ]) {
      expect(chip.sent).toContain(part);
    }
  });

  it("name the canvas screen an annotation is in", () => {
    const root = "/work/app";
    const chip = annotationChip(
      {
        annotation: annotation({
          url: "chat://files/work/app/.chat/canvases/recipes/screens/recipe.html",
          title: "Recipe",
          viewport: { width: 393, height: 852 },
          screen: { canvas: "Recipe app", artboard: "recipe", name: "Recipe", file: "screens/recipe.html" },
        }),
        image: null,
        n: 1,
      },
      root,
    );
    expect(chip.reference).toBe("Annotation 1 on Recipe › button.cta — Make this bigger and bluer");
    expect(chip.sent).toContain("Annotation 1 on the “Recipe” screen (@.chat/canvases/recipes/screens/recipe.html) of the canvas “Recipe app”");
    expect(chip.sent).toContain("Box: 120×48 at (40, 300) in a 393×852 screen");
    expect(chip.sent).not.toContain("chat://");
  });
});
