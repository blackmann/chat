// The browser tab and canvases: pages (src-tauri/src/browser.rs) in tabs of
// their own, annotations into the composer, agents' pages, and the Context
// page's Servers and Prototypes. See src/app/README-contracts.md.
export { BrowserTab } from "./browser-tab";
export { ThreadServers, Prototypes } from "./context";
export { openBrowser, openCanvas, startBrowser, themeCss } from "./wiring";
export { browserTabName, browserGlyph, usePages, usePage, pageName } from "./store";
export { annotationChip } from "./chips";
