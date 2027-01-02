// The chat composer (composer_view.rs, mentions.rs, commands.rs): a rich
// input where files, snippets and quotes sit as chips, the `@` and `/` menus
// over it, and its footer of pickers. One per chat; a smaller one, with no
// footer, writes to a thread in a tab of its own.
import { Compartment, EditorSelection, type Extension } from "@codemirror/state";
import { EditorView, placeholder as placeholderExt } from "@codemirror/view";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { composerBus } from "../chat/bus";
import { ipc, isBusy, useProjects, useSettings, useThread, type ProjectId, type ThreadId } from "../ipc";
import { ContextMenu, menuKeys, toast, type MenuEntry } from "../ui";
import { mentionPaths, onIndex, pasteAttachments, peekIndex, prefersText, projectIndex, storePastedImage, type Dropped } from "./api";
import { ChipCard } from "./chip-card";
import {
  APP_COMMANDS,
  chipDraft,
  CLIP_MIME,
  commandMatches,
  commandPrefix,
  concat,
  emptyDraft,
  fillCommand,
  fromClip,
  mention,
  pathChip,
  pathIcon,
  plain,
  queryAt,
  sentPath,
  slice,
  toClip,
  trimmed,
  type Chip,
  type Draft,
} from "./doc";
import { registerDrop, useDragOver, drafts } from "./drafts";
import { chipField, draftOf, extensions, insertPlain, replaceSpec, setCommands, stateFor, type Hooks } from "./editor";
import { Footer, SendButtons } from "./footer";
import { rank, type Indexed } from "./fuzzy";
import { CommandMenu, MentionMenu } from "./menus";
import "./composer.css";

export interface ComposerProps {
  threadId: ThreadId;
  projectId: ProjectId;
  /** `child`: a thread's own tab; one to eight lines, no footer. */
  variant?: "main" | "child";
  placeholder?: string;
  /** A message went (after the draft is cleared): the chat follows it down. */
  onSend?: (draft: Draft) => void;
}

/** The last copy from a composer, for pastes that come back without their chips (the clipboard plugin reads text only). */
let lastCopy: { plain: string; part: Draft } | null = null;

const readClipboard = async (): Promise<string> => {
  try {
    const { readText } = await import("@tauri-apps/plugin-clipboard-manager");
    return (await readText()) ?? "";
  } catch {
    return navigator.clipboard?.readText().catch(() => "") ?? "";
  }
};
const writeClipboard = async (text: string) => {
  try {
    const { writeText } = await import("@tauri-apps/plugin-clipboard-manager");
    await writeText(text);
  } catch {
    await navigator.clipboard?.writeText(text).catch(() => {});
  }
};

const droppedChip = (d: Dropped): Chip => mention(d.name, d.sent, pathIcon(d.path, d.dir), d.image);
const imageChip = (path: string): Chip => mention("Pasted image", sentPath(path, null), pathIcon(path, false), path);
/** Chips with a space after each, as dropped files go in. */
const spaced = (chips: Chip[]): Draft => concat(...chips.map((c) => chipDraft(c, " ")));

function base64(buffer: ArrayBuffer): string {
  let out = "";
  const bytes = new Uint8Array(buffer);
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

interface Snap {
  text: string;
  head: number;
  focused: boolean;
}

export function Composer({ threadId, projectId, variant = "main", placeholder, onSend }: ComposerProps) {
  const child = variant === "child";
  const hint = placeholder ?? (child ? "Message this thread" : "Ask anything, @ files, / commands");
  const thread = useThread(threadId);
  const meta = thread?.meta ?? null;
  const settings = useSettings();
  const project = useProjects().find((p) => p.id === projectId);
  const root = project?.path ?? null;
  const dragOver = useDragOver(threadId);

  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const [snap, setSnap] = useState<Snap>({ text: "", head: 0, focused: false });
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);
  const [hovered, setHovered] = useState<{ chip: Chip; element: HTMLElement } | null>(null);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number; selected: boolean; pasteable: boolean } | null>(null);
  const built = useSyncExternalStore(
    (l) => onIndex(projectId, l),
    () => peekIndex(projectId),
  );

  // ── Menus ───────────────────────────────────────────────────────────────
  const commandNames = ["prototype", ...(meta?.commands ?? []).map(([n]) => n)];
  const mentionQuery = !dismissed && snap.focused ? queryAt(snap.text, snap.head) : null;
  const prefix = !dismissed && snap.focused && !mentionQuery ? commandPrefix(snap.text, snap.head) : null;
  const commands = prefix !== null ? commandMatches(prefix, meta?.commands ?? []) : [];
  const index = mentionQuery ? built : null;
  // Built in the background once `@` is typed, and again once it's stale.
  useEffect(() => void (mentionQuery && projectIndex(projectId)), [mentionQuery?.query, projectId]);
  const mentions: Indexed[] = mentionQuery && index ? rank(index, mentionQuery.query) : [];
  const menu = mentionQuery ? "mention" : commands.length ? "command" : null;
  const count = menu === "mention" ? mentions.length : commands.length;
  const at = Math.min(active, Math.max(0, count - 1));

  // ── Editing ─────────────────────────────────────────────────────────────
  const sync = (v: EditorView) => {
    const s = v.state;
    setSnap({ text: s.doc.toString(), head: s.selection.main.head, focused: v.hasFocus });
    composerBus.publish(live.current.threadId, draftOf(s));
  };
  const load = (v: EditorView, draft: Draft, selection?: { anchor: number; head: number }) => {
    v.setState(stateFor(draft, ext.current!, selection));
    v.dispatch({ effects: setCommands.of(live.current.commandNames) });
    setHovered(null);
    sync(v);
  };
  const insert = (content: Draft, focus = true) => {
    const v = view.current;
    if (!v || !content.text) return;
    v.dispatch(replaceSpec(v.state, content, undefined, undefined, "input.paste"));
    if (focus) v.focus();
  };
  const addPaths = async (paths: string[]) => {
    let chips: Chip[];
    try {
      chips = (await mentionPaths(live.current.projectId, paths)).map(droppedChip);
    } catch {
      chips = paths.map((p) => pathChip(p, live.current.root));
    }
    insert(spaced(chips));
  };

  const submit = () => {
    const v = view.current;
    if (!v) return;
    const draft = draftOf(v.state);
    const id = live.current.threadId;
    ipc.sendMessage(id, draft).catch((error) => {
      toast({ title: "Couldn't send the message", detail: String(error), tone: "failed" });
      // Back where it was, unless something has been typed since.
      if (view.current && !view.current.state.doc.length && live.current.threadId === id) load(view.current, draft);
    });
    if (trimmed(draft).text) {
      load(v, emptyDraft());
      live.current.onSend?.(draft);
    }
  };

  const pickMention = (i: number) => {
    const v = view.current;
    const q = live.current.mentionQuery;
    const item = live.current.mentions[i];
    if (!v || !q || !item) return false;
    const icon = item.symbol ? "app-icons/braces.svg" : pathIcon(item.path, item.kind === "dir");
    const image = item.kind === "file" && /\.(png|jpe?g|gif|webp|bmp|tiff?)$/i.test(item.path) ? item.path : null;
    v.dispatch(replaceSpec(v.state, chipDraft(mention(item.label, item.sent, icon, image), " "), q.at, v.state.selection.main.head));
    setDismissed(true);
    v.focus();
    return true;
  };
  const pickCommand = (i: number) => {
    const v = view.current;
    const picked = live.current.commands[i];
    if (!v || !picked) return false;
    const { to, insert: text } = fillCommand(v.state.doc.toString(), picked[0]);
    v.dispatch({ changes: { from: 0, to, insert: text }, selection: EditorSelection.cursor(text.length), userEvent: "input.complete", scrollIntoView: true });
    setDismissed(true);
    v.focus();
    return true;
  };

  /** What the system clipboard brings that isn't the composer's own: Finder files, a picture, or text. */
  const pasteFromSystem = async (text: string, file: File | null) => {
    const v = view.current;
    if (!v) return;
    let pasted = null;
    try {
      pasted = await pasteAttachments(live.current.projectId, text || null);
    } catch {
      // Not in the app: the text it is.
    }
    if (pasted?.kind === "files") return insert(spaced(pasted.files.map(droppedChip)));
    if (pasted?.kind === "image") return insert(chipDraft(imageChip(pasted.path), " "));
    // Where the pasteboard isn't read directly, the webview's picture.
    if (file && !prefersText(text)) {
      const path = await storePastedImage(base64(await file.arrayBuffer()), file.type).catch(() => null);
      if (path) return insert(chipDraft(imageChip(path), " "));
    }
    if (text) insertPlain(v, text);
  };
  const ownClip = (text: string) => (lastCopy && text === lastCopy.plain ? lastCopy.part : null);

  const copySelection = (v: EditorView, cut: boolean, event?: ClipboardEvent) => {
    const sel = v.state.selection.main;
    if (sel.empty) return;
    const part = slice(draftOf(v.state), sel.from, sel.to);
    const clip = toClip(part);
    lastCopy = { plain: clip.plain, part };
    if (event?.clipboardData) {
      event.clipboardData.setData("text/plain", clip.plain);
      event.clipboardData.setData(CLIP_MIME, clip.json);
    } else void writeClipboard(clip.plain);
    if (cut) v.dispatch({ changes: { from: sel.from, to: sel.to }, selection: EditorSelection.cursor(sel.from), userEvent: "delete.cut", scrollIntoView: true });
  };

  const hooks: Hooks = {
    enter() {
      if (menu === "mention" && pickMention(at)) return true;
      if (menu === "command" && pickCommand(at)) return true;
      submit();
      return true;
    },
    step(delta) {
      if (!menu || !count) return false;
      setActive((at + delta + count) % count);
      return true;
    },
    tab: () => (menu === "mention" ? pickMention(at) : menu === "command" ? pickCommand(at) : false),
    escape() {
      if (menu) {
        setDismissed(true);
        return true;
      }
      const m = live.current.meta;
      if (m && isBusy(m.state)) {
        void ipc.stopTurn(m.id).catch(() => {});
        return true;
      }
      return false;
    },
    copy(v, event, cut) {
      event.preventDefault();
      copySelection(v, cut, event);
      return true;
    },
    paste(v, event) {
      const data = event.clipboardData;
      if (!data) return false;
      event.preventDefault();
      const text = data.getData("text/plain");
      // Copied from a composer: the chips come back as chips.
      const clip = fromClip(data.getData(CLIP_MIME)) ?? ownClip(text);
      if (clip) {
        v.dispatch(replaceSpec(v.state, clip, undefined, undefined, "input.paste"));
        return true;
      }
      const file = [...data.files].find((f) => f.type.startsWith("image/")) ?? null;
      void pasteFromSystem(text, file);
      return true;
    },
    contextMenu(v, event) {
      event.preventDefault();
      // The caret goes where it lands, unless that's in the selection, which the menu then acts on.
      const pos = v.posAtCoords({ x: event.clientX, y: event.clientY }) ?? v.state.doc.length;
      const sel = v.state.selection.main;
      if (sel.empty || pos < sel.from || pos > sel.to) v.dispatch({ selection: EditorSelection.cursor(pos) });
      v.focus();
      const { clientX: x, clientY: y } = event;
      const selected = !v.state.selection.main.empty;
      void readClipboard().then((text) => setMenuAt({ x, y, selected, pasteable: !!text }));
      return true;
    },
  };

  // What the editor's handlers read: this render's values.
  const live = useRef({ threadId, projectId, root, meta, onSend, hooks, mentionQuery, mentions, commands, commandNames });
  live.current = { threadId, projectId, root, meta, onSend, hooks, mentionQuery, mentions, commands, commandNames };

  const slot = useRef(new Compartment());
  const ext = useRef<Extension | null>(null);
  ext.current ??= [
    extensions({ hooks: () => live.current.hooks, placeholder: slot.current, placeholderText: hint }),
    EditorView.updateListener.of((u) => {
      if (u.docChanged || u.focusChanged || u.selectionSet) sync(u.view);
      // Typing, or leaving, brings a dismissed menu back and starts it at the top.
      if (u.docChanged || (u.focusChanged && !u.view.hasFocus)) {
        setDismissed(false);
        setActive(0);
      }
      if (u.docChanged) setHovered(null);
    }),
  ];

  // The editor, made once; drafts come and go through its state.
  useLayoutEffect(() => {
    const v = new EditorView({ parent: host.current!, state: stateFor(emptyDraft(), ext.current!) });
    view.current = v;
    return () => {
      v.destroy();
      view.current = null;
    };
  }, []);

  // Each thread keeps its draft while another shows.
  useLayoutEffect(() => {
    const v = view.current!;
    const saved = drafts.take(threadId);
    load(v, saved?.draft ?? emptyDraft(), saved && { anchor: saved.anchor, head: saved.head });
    const unregister = composerBus.register(threadId, {
      insertChip: (chip) => insert(chipDraft(chip, " "), false),
      focus: () => view.current?.focus(),
      setText: (text) => view.current && load(view.current, plain(text)),
      insertText: (text) => view.current && insertPlain(view.current, text, "input.type"),
      replaceChip: (old, next) => {
        const v = view.current;
        const at = v?.state.field(chipField).find((p) => p.chip.sent === old.sent);
        if (!v || !at) return;
        // One taken out takes the space after it; the caret stays where it was in the rest of the text.
        let end = at.pos + 1;
        if (!next && v.state.sliceDoc(end, end + 1) === " ") end++;
        const removed = next ? 0 : end - at.pos;
        const keep = (i: number) => (i >= end ? i - removed : i > at.pos ? at.pos : i);
        const { anchor, head } = v.state.selection.main;
        v.dispatch({ ...replaceSpec(v.state, next ? chipDraft(next) : emptyDraft(), at.pos, end, "input"), selection: EditorSelection.create([EditorSelection.range(keep(anchor), keep(head))]), scrollIntoView: false });
      },
      submit: () => submit(),
    });
    const undrop = registerDrop(threadId, (paths) => void addPaths(paths));
    return () => {
      const sel = v.state.selection.main;
      drafts.keep(threadId, { draft: draftOf(v.state), anchor: sel.anchor, head: sel.head });
      unregister();
      undrop();
    };
  }, [threadId]);

  const commandKey = commandNames.join("\n");
  useEffect(() => {
    view.current?.dispatch({ effects: setCommands.of(commandNames) });
  }, [commandKey]);
  useEffect(() => {
    view.current?.dispatch({ effects: slot.current.reconfigure(placeholderExt(hint)) });
  }, [hint]);

  // A hovered chip shows its picture or comment.
  const onPointerOver = (event: React.PointerEvent) => {
    const v = view.current;
    const element = (event.target as Element).closest?.(".composer-chip") as HTMLElement | null;
    if (!v || !element || event.buttons) return;
    if (hovered?.element === element) return;
    const pos = v.posAtDOM(element);
    const chip = v.state.field(chipField).find((p) => p.pos === pos)?.chip;
    setHovered(chip ? { chip, element } : null);
  };
  const onPointerOut = (event: React.PointerEvent) => {
    const to = (event.relatedTarget as Element | null)?.closest?.(".composer-chip");
    if (hovered && to !== hovered.element) setHovered(null);
  };

  const attach = async () => {
    try {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const picked = await open({ multiple: true, directory: false, title: "Attach" });
      const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
      if (paths.length) await addPaths(paths);
    } catch {
      // No dialog outside the app.
    }
  };

  const editMenu = (): MenuEntry[] => {
    const v = view.current;
    return [
      { label: "Cut", shortcut: menuKeys("secondary-x"), disabled: !menuAt?.selected, onSelect: () => v && copySelection(v, true) },
      { label: "Copy", shortcut: menuKeys("secondary-c"), disabled: !menuAt?.selected, onSelect: () => v && copySelection(v, false) },
      {
        label: "Paste",
        shortcut: menuKeys("secondary-v"),
        disabled: !menuAt?.pasteable,
        onSelect: () =>
          void readClipboard().then((text) => {
            const clip = ownClip(text);
            if (clip) insert(clip);
            else void pasteFromSystem(text, null);
          }),
      },
      "separator",
      { label: "Select All", shortcut: menuKeys("secondary-a"), onSelect: () => v && v.dispatch({ selection: EditorSelection.range(0, v.state.doc.length) }) },
    ];
  };

  const empty = !snap.text.trim();
  const menus = menu === "mention" ? (
    <MentionMenu items={mentions} active={at} indexing={index === null} onPick={pickMention} />
  ) : menu === "command" ? (
    <CommandMenu commands={commands} active={at} onPick={pickCommand} />
  ) : null;
  const overlays = (
    <>
      {hovered && <ChipCard chip={hovered.chip} element={hovered.element} />}
      <ContextMenu at={menuAt} entries={editMenu} width={180} onClose={() => setMenuAt(null)} />
    </>
  );
  const input = <div ref={host} className="composer-input" onPointerOver={onPointerOver} onPointerOut={onPointerOut} onPointerLeave={() => setHovered(null)} />;

  if (child) {
    return (
      <div className="composer-child" data-drop={dragOver || undefined} data-focused={snap.focused || undefined} onMouseDown={(e) => e.target === e.currentTarget && (e.preventDefault(), view.current?.focus())}>
        {menus}
        {input}
        {overlays}
      </div>
    );
  }
  return (
    <div className="composer" data-drop={dragOver || undefined} data-focused={snap.focused || undefined}>
      {menus}
      <div className="composer-top" onMouseDown={(e) => e.target === e.currentTarget && (e.preventDefault(), view.current?.focus())}>
        {input}
        <SendButtons meta={meta} empty={empty} followUp={settings?.follow_up_mode ?? "queue"} onSend={submit} />
      </div>
      <div className="composer-spacer" onMouseDown={(e) => (e.preventDefault(), view.current?.focus())} />
      {meta && <Footer meta={meta} settings={settings} started={(thread?.blocks.length ?? 0) > 0} onAttach={() => void attach()} />}
      {overlays}
    </div>
  );
}

// The app's own commands, for whoever lists them elsewhere.
export { APP_COMMANDS };
