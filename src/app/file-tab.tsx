// A file's tab (editing.rs): the editor over the file, saved as settings
// say (when focus leaves, after a pause, or only on ⌘ S), with an unsaved
// mark and Revert; a banner when the file changes on disk under unsaved
// edits; Markdown shown rendered, beside or instead of its source. Edits
// live in `buffers` outside the view, so switching tab or project keeps them.
import { convertFileSrc } from "@tauri-apps/api/core";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useEffect, useReducer, useRef, useState } from "react";
import { CodeEditor, PaneHeader, type CodeEditorHandle } from "../editor";
import { ipc, on, useSettings, type FileRead, type Path } from "../ipc";
import { Markdown } from "../markdown";
import { LspBadge, useLsp } from "../lsp";
import { cursorLines } from "./navigation";
import { ask, Button, EmptyState, Icon, MenuButton, Pill, toast } from "../ui";
import { provide } from "./commands";
import { useCurrent } from "./current";
import { home, setMissing } from "./env";
import { editorEntries, revealItem } from "./menus";
import { relative } from "./tabs";
import { guardClose } from "./workspace";

/** The default pause before saving, in the after-a-delay mode. */
const SAVE_DELAY = 1000;

interface Buffer {
  /** What's in the editor. */
  text: string;
  /** What's on disk, as last read or written. */
  saved: string;
  /** The disk changed under unsaved edits. */
  conflict: boolean;
}

const buffers = new Map<Path, Buffer>();
const dirty = (b: Buffer | undefined) => !!b && b.text !== b.saved;

/** Whether a file has edits not yet on disk. */
export const unsaved = (path: Path) => dirty(buffers.get(path));

const under = (path: Path, dir: Path) => path === dir || path.startsWith(dir + "/");

/** Whether any file at or inside `dir` has unsaved edits. */
export const unsavedUnder = (dir: Path) => [...buffers].some(([p, b]) => under(p, dir) && dirty(b));

/** Forget edits at or inside `dir` (it went to the Trash): closing their tabs
 *  after this can't save them back and bring the file back. */
export function dropEdits(dir: Path) {
  for (const p of [...buffers.keys()]) if (under(p, dir)) buffers.delete(p);
}

/** What was at `from` is now at `to` (a move): held edits and preview modes
 *  follow, so a tab retargeted to the new path keeps its unsaved text. */
export function moveEdits(from: Path, to: Path) {
  const moved = (p: Path) => to + p.slice(from.length);
  for (const [p, b] of [...buffers]) {
    if (!under(p, from)) continue;
    buffers.delete(p);
    buffers.set(moved(p), b);
  }
  for (const [p, m] of [...previews]) {
    if (!under(p, from)) continue;
    previews.delete(p);
    previews.set(moved(p), m);
  }
}

/** Writes every held edit, for a restart (the in-app update). A file whose
 *  disk copy changed under the edits isn't overwritten, so that one fails. */
export async function saveAllBuffers(dir?: Path): Promise<boolean> {
  let ok = true;
  for (const [path, b] of buffers) {
    // Only those at or inside `dir`, given one (a move saves what goes).
    if (!dirty(b) || (dir != null && !under(path, dir))) continue;
    if (b.conflict) { ok = false; continue; }
    try {
      await ipc.writeFile(path, b.text);
      b.saved = b.text;
    } catch {
      ok = false;
    }
  }
  return ok;
}

/** Lines to show when the file next shows: `revealInFile` from a link or a definition. */
type Select = (text: string) => { from: number; to: number } | null;
const reveals = new Map<Path, { lines: [number, number]; seq: number; select?: Select }>();
const revealListeners = new Set<() => void>();
let revealSeq = 0;
/** `select`, given the editor's text, picks offsets to select there (a search match). */
export function revealInFile(path: Path, lines: [number, number], select?: Select) {
  reveals.set(path, { lines, seq: ++revealSeq, select });
  revealListeners.forEach((l) => l());
}

type Preview = "source" | "split" | "rendered";
const previews = new Map<Path, Preview>();

export function FileTab({ tabId, path, active }: { tabId: number; path: Path; active: boolean }) {
  const settings = useSettings();
  const { roots, thread } = useCurrent();
  const [read, setRead] = useState<FileRead | null>(null);
  const [, redraw] = useReducer((n: number) => n + 1, 0);
  const editor = useRef<CodeEditorHandle>(null);
  const saveTimer = useRef(0);
  const [preview, setPreview] = useState<Preview>(previews.get(path) ?? "source");
  const mode = settings?.save_mode ?? "focus_change";
  const manual = mode === "manual";
  const buffer = buffers.get(path);
  const markdown = /\.(md|markdown|mdx)$/i.test(path);
  const image = /\.(png|jpe?g|gif|webp|svg|ico|bmp|avif)$/i.test(path);

  const save = async (): Promise<boolean> => {
    window.clearTimeout(saveTimer.current);
    const b = buffers.get(path);
    if (!b || !dirty(b)) return true;
    const text = b.text;
    try {
      await ipc.writeFile(path, text);
      b.saved = text;
      b.conflict = false;
      redraw();
      return true;
    } catch (error) {
      toast({ title: `Couldn't save ${path.split("/").pop()}`, detail: String(error), tone: "failed" });
      return false;
    }
  };

  // Read it, unless edits are already held for it.
  useEffect(() => {
    let live = true;
    ipc.readFile(path).then((r) => {
      if (!live) return;
      setRead(r);
      setMissing(path, r.kind === "missing");
      if (r.kind === "text" && !buffers.has(path)) buffers.set(path, { text: r.text, saved: r.text, conflict: false });
      redraw();
    });
    return () => {
      live = false;
    };
  }, [path]);

  // The disk changed: an editor without unsaved edits takes it; one with them asks.
  useEffect(() => {
    ipc.watchFile(path).catch(() => {});
    const stop = on("file_changed", async (change) => {
      if (change.path !== path) return;
      if (change.change === "removed") return setMissing(path, true);
      setMissing(path, false);
      const disk = await ipc.readFile(path);
      if (disk.kind !== "text") return setRead(disk);
      const b = buffers.get(path);
      if (!b) return;
      if (b.saved === disk.text) return;
      if (dirty(b)) b.conflict = true;
      else {
        b.saved = b.text = disk.text;
        editor.current?.setValue(disk.text);
      }
      redraw();
    });
    return () => {
      stop();
      ipc.unwatchFile(path).catch(() => {});
    };
  }, [path]);

  // ⌘ S for this tab; and closing it asks about unsaved edits left to ⌘ S.
  useEffect(() => provide(`save:${tabId}`, () => void save()), [tabId, path]);
  useEffect(
    () =>
      guardClose(tabId, async () => {
        const b = buffers.get(path);
        if (!dirty(b)) return true;
        if (!manual) return save();
        const answer = await ask({
          title: `Save your changes to ${path.split("/").pop()}?`,
          detail: "Your edits will be lost if you don't save them.",
          choices: [
            { label: "Don't Save", value: "drop" as const, aside: true },
            { label: "Save", value: "save" as const, variant: "primary", default: true },
          ],
        });
        if (answer === "save") return save();
        if (answer === "drop") {
          buffers.delete(path);
          return true;
        }
        return false;
      }),
    [tabId, path, manual],
  );
  // A tab that closes for good lets go of its buffer.
  useEffect(() => () => void (buffers.get(path) && !dirty(buffers.get(path)) && buffers.delete(path)), [path]);

  // Lines asked for (a link, a definition) show once the file does.
  useEffect(() => {
    const show = () => {
      const r = reveals.get(path);
      if (!r || !active || !editor.current) return;
      reveals.delete(path);
      editor.current.revealLines({ from: r.lines[0], to: r.lines[1] });
      const view = editor.current.view;
      const range = view && r.select?.(view.state.doc.toString());
      if (view && range && range.to <= view.state.doc.length) view.dispatch({ selection: { anchor: range.from, head: range.to } });
    };
    show();
    revealListeners.add(show);
    return () => void revealListeners.delete(show);
  }, [path, active, read]);

  const onChange = (text: string) => {
    const b = buffers.get(path);
    if (!b) return;
    const was = dirty(b);
    b.text = text;
    if (dirty(b) !== was) redraw();
    if (mode === "after_delay" && dirty(b)) {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(save, Math.min(60000, Math.max(100, settings?.save_delay_ms ?? SAVE_DELAY)));
    }
  };

  const revert = async () => {
    const disk = await ipc.readFile(path);
    if (disk.kind !== "text") return;
    buffers.set(path, { text: disk.text, saved: disk.text, conflict: false });
    editor.current?.setValue(disk.text);
    redraw();
  };
  const keepMine = async () => {
    const disk = await ipc.readFile(path);
    const b = buffers.get(path);
    if (!b) return;
    b.conflict = false;
    if (disk.kind === "text") b.saved = disk.text;
    redraw();
  };

  const lsp = useLsp(read?.kind === "text" ? path : null, buffer?.text ?? null);
  const shown = relative(path, roots, home);
  const edited = !!thread?.meta.changes.some((c) => c.path === path);
  const lines = buffer ? buffer.text.split("\n").length : 0;
  const isDirty = dirty(buffer);
  const setMode = (p: Preview) => {
    previews.set(path, p);
    setPreview(p);
  };

  const header = (
    <PaneHeader icon="file-code" path={shown}>
      {edited && (
        <Pill color="var(--amber)" background="var(--amber-tint)">
          Edited in this thread
        </Pill>
      )}
      {isDirty && (
        <>
          <span className="unsaved">
            <span className="unsaved-dot" />
            {manual ? `Unsaved · ${keysLabel()}` : "Unsaved"}
          </span>
          <Button variant="ghost" size="xs" tooltip="Throw away the unsaved edits" onClick={revert}>
            Revert
          </Button>
        </>
      )}
      <LspBadge path={path} />
      {read?.kind === "text" && <span className="pane-note">{lines} lines</span>}
      {markdown && read?.kind === "text" && (
        <span className="preview-modes">
          <Button variant="ghost" size="xs" icon="file-code" tooltip="Source" selected={preview === "source"} onClick={() => setMode("source")} />
          <Button variant="ghost" size="xs" icon="columns" tooltip="Side by side" selected={preview === "split"} onClick={() => setMode("split")} />
          <Button variant="ghost" size="xs" icon="eye" tooltip="Rendered" selected={preview === "rendered"} onClick={() => setMode("rendered")} />
        </span>
      )}
      <MenuButton variant="ghost" size="xs" icon="external-link" width={220} align="end" entries={() => [...editorEntries(path, false), "separator", revealItem(path)]}>
        Open with
      </MenuButton>
    </PaneHeader>
  );

  let body;
  if (!read) body = <div className="file-loading" />;
  else if (read.kind === "missing" && !buffer) body = <EmptyState icon="file-text" title={shown} detail="This file is no longer open." />;
  else if (read.kind === "binary" && image) body = <div className="file-picture"><img src={convertFileSrc(path)} alt={shown} /></div>;
  else if (read.kind === "binary") body = <EmptyState icon="file-text" title={shown} detail="This file isn't text." />;
  else if (read.kind === "too_large") body = <EmptyState icon="file-text" title={shown} detail={`This file is too large to open here (${Math.round(read.size / 1024 / 1024)} MB).`} />;
  else {
    const code = (
      <CodeEditor
        {...lsp}
        ref={editor}
        onCursorLine={(line) => cursorLines.set(path, line)}
        path={path}
        value={buffer?.text ?? ""}
        onChange={onChange}
        onSave={() => void save()}
        onBlur={() => mode === "focus_change" && void save()}
        tabWidth={settings?.tab_width ?? undefined}
        guides={settings?.indent_guides ?? true}
        wrap={settings?.word_wrap ?? false}
        dirty={isDirty}
        readClipboard={() => readText()}
        writeClipboard={(text) => writeText(text)}
        className="file-editor"
      />
    );
    const rendered = (
      <div className="file-rendered">
        <Markdown text={buffer?.text ?? ""} baseDir={path.slice(0, path.lastIndexOf("/"))} />
      </div>
    );
    body = !markdown || preview === "source" ? code : preview === "rendered" ? rendered : (
      <div className="file-split">
        {code}
        <div className="file-split-rule" />
        {rendered}
      </div>
    );
  }

  return (
    <div className="file-tab">
      {header}
      {buffer?.conflict && (
        <div className="banner">
          <Icon name="triangle-alert" size={13} className="amber" />
          <span className="grow">This file changed on disk while you were editing it.</span>
          <Button variant="ghost" size="xs" tooltip="Take the file as it is on disk, dropping your edits" onClick={revert}>
            Reload
          </Button>
          <Button variant="ghost" size="xs" tooltip="Keep your edits; saving writes them over the disk's" onClick={keepMine}>
            Keep mine
          </Button>
        </div>
      )}
      {body}
    </div>
  );
}

const keysLabel = () => (navigator.platform.includes("Mac") ? "⌘ S" : "Ctrl+S");
