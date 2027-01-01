// Mermaid diagrams, drawn once their fence closes. Mermaid is big, so it's
// loaded the first time a diagram shows, into its own chunk.
import type { Mermaid } from "mermaid";

/** Whether a fence's language names Mermaid. */
export function isMermaid(lang: string | undefined): boolean {
  const name = (lang ?? "").trim().split(/\s/)[0].toLowerCase();
  return name === "mermaid" || name === "mmd";
}

/** The app's colours where a diagram is drawn, resolved from the theme's `light-dark()` pairs. */
export interface DiagramColors {
  dark: boolean;
  background: string;
  panel: string;
  text: string;
  muted: string;
  border: string;
  blue: string;
  blueTint: string;
  green: string;
  greenTint: string;
  amberTint: string;
  redTint: string;
  font: string;
}

/** The colours under `element`, which may sit in a `.theme-dark` of its own. */
export function diagramColors(element: Element): DiagramColors {
  const probe = document.createElement("span");
  probe.style.display = "none";
  element.appendChild(probe);
  const read = (name: string) => {
    probe.style.color = `var(${name})`;
    return getComputedStyle(probe).color;
  };
  const scheme = getComputedStyle(element).colorScheme;
  const dark = scheme.includes("dark") && (!scheme.includes("light") || matchMedia("(prefers-color-scheme: dark)").matches);
  const colors: DiagramColors = {
    dark,
    background: read("--background"),
    panel: read("--panel"),
    text: read("--text"),
    muted: read("--muted"),
    border: read("--border"),
    blue: read("--blue"),
    blueTint: read("--blue-tint"),
    green: read("--green"),
    greenTint: read("--green-tint"),
    amberTint: read("--amber-tint"),
    redTint: read("--red-tint"),
    font: getComputedStyle(element).fontFamily,
  };
  probe.remove();
  return colors;
}

let mermaid: Promise<Mermaid> | null = null;
const load = () => (mermaid ??= import("mermaid").then((m) => m.default));

/** Diagrams drawn, by source and colours. */
const drawn = new Map<string, Promise<string | null>>();
let queue: Promise<unknown> = Promise.resolve();
let next = 0;

/** `source` drawn as SVG in `colors`, or null when it doesn't parse. */
export function renderDiagram(source: string, colors: DiagramColors): Promise<string | null> {
  const key = JSON.stringify([source, colors]);
  let hit = drawn.get(key);
  if (hit) return hit;
  // One at a time: the theme is set globally for each.
  hit = queue.then(async () => {
    const m = await load();
    m.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      theme: "base",
      fontFamily: colors.font,
      themeVariables: {
        darkMode: colors.dark,
        background: colors.panel,
        fontFamily: colors.font,
        fontSize: "13px",
        primaryColor: colors.blueTint,
        primaryTextColor: colors.text,
        primaryBorderColor: colors.blue,
        secondaryColor: colors.greenTint,
        secondaryTextColor: colors.text,
        secondaryBorderColor: colors.green,
        tertiaryColor: colors.amberTint,
        tertiaryTextColor: colors.text,
        tertiaryBorderColor: colors.border,
        lineColor: colors.muted,
        textColor: colors.text,
        mainBkg: colors.blueTint,
        nodeBorder: colors.blue,
        clusterBkg: colors.background,
        clusterBorder: colors.border,
        edgeLabelBackground: colors.panel,
        noteBkgColor: colors.amberTint,
        noteTextColor: colors.text,
        noteBorderColor: colors.border,
        actorBkg: colors.blueTint,
        actorBorder: colors.blue,
        actorTextColor: colors.text,
        signalColor: colors.text,
        signalTextColor: colors.text,
        labelBoxBkgColor: colors.blueTint,
        labelTextColor: colors.text,
        errorBkgColor: colors.redTint,
      },
    });
    try {
      if (!(await m.parse(source, { suppressErrors: true }))) return null;
      const { svg } = await m.render(`md-mermaid-${next++}`, source);
      return svg;
    } catch {
      return null;
    } finally {
      // A failed render leaves its scratch element behind.
      document.querySelectorAll('[id^="dmd-mermaid-"]').forEach((e) => e.remove());
    }
  });
  queue = hit.catch(() => null);
  if (drawn.size > 64) drawn.clear();
  drawn.set(key, hit);
  return hit;
}

/** Calls `onChange` when the app's or the system's light/dark changes. */
export function onSchemeChange(onChange: () => void): () => void {
  const media = matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", onChange);
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
  return () => {
    media.removeEventListener("change", onChange);
    observer.disconnect();
  };
}
