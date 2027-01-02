// The browser tab's pages as the backend tells them (src-tauri/src/browser.rs):
// each page's state by its id, kept current by the `page` event, and how a
// page's tab is named and marked.
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useSyncExternalStore } from "react";
import type { IconName } from "../ui";

export type Platform = "mobile" | "web";
export type Device = "desktop" | "tablet" | "phone";

export interface Viewport {
  preset: number | null;
  rotated: boolean;
}

export interface PageView {
  id: number;
  url: string;
  title: string;
  loading: boolean;
  notes: number;
  annotating: boolean;
  canvas: { dir: string; platform: Platform | null } | null;
  viewport: Viewport;
  label: string;
  device: Device | null;
  project: number | null;
  error: string | null;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Layout {
  page: Rect;
  frame: Rect | null;
  size: [number, number];
  zoom: number;
  label: string;
}

export interface Preset {
  name: string;
  width: number;
  height: number;
  device: Device;
}

const pages = new Map<number, PageView>();
const listeners = new Set<() => void>();
let version = 0;

function bump() {
  version++;
  for (const l of [...listeners]) l();
}

export function putPage(view: PageView) {
  pages.set(view.id, view);
  bump();
}

export const page = (id: number) => pages.get(id) ?? null;

let listening = false;
function follow() {
  if (listening) return;
  listening = true;
  listen<PageView>("page", (e) => putPage(e.payload)).catch(() => {});
}

/** Ask for a page's state (after a reload of the interface, say). */
export function fetchPage(id: number) {
  follow();
  invoke<PageView | null>("page_state", { id })
    .then((v) => v && putPage(v))
    .catch(() => {});
}

/** Every page's state: subscribe to re-render as any changes (tab names). */
export function usePages(): number {
  follow();
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => version,
  );
}

export function usePage(id: number): PageView | null {
  usePages();
  return page(id);
}

/** A page's name: its title, or where it is. */
export function pageName(view: PageView | null): string {
  if (!view) return "Browser";
  if (view.url === "about:blank") return "New tab";
  if (view.title.trim()) return view.title.trim();
  const rest = view.url.includes("://") ? view.url.slice(view.url.indexOf("://") + 3) : view.url;
  return rest.replace(/\/+$/, "") || "Browser";
}

/** A browser tab's name and detail, as the strip shows it. */
export function browserTabName(id: number): [string, string] {
  const view = page(id);
  if (!view) return ["Browser", ""];
  return [pageName(view), view.canvas ? "Prototype" : ""];
}

/** A page's mark: a canvas's platform, or the globe. */
export function browserGlyph(id: number): IconName {
  const p = page(id)?.canvas?.platform;
  return p === "web" ? "laptop" : p === "mobile" ? "smartphone" : "globe";
}

let presets: Preset[] | null = null;
export async function loadPresets(): Promise<Preset[]> {
  presets ??= await invoke<Preset[]>("page_presets").catch(() => []);
  return presets;
}
