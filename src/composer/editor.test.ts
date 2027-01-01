// @vitest-environment jsdom
import { redo, undo } from "@codemirror/commands";
import { Compartment, EditorState, type Transaction } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { chipDraft, concat, OBJ, plain, type Chip } from "./doc";
import { chipField, draftOf, extensions, replaceSpec, stateFor, type Hooks } from "./editor";

const no = () => false;
const hooks: Hooks = { enter: no, step: no, tab: no, escape: no, copy: no, paste: no, contextMenu: no };
const ext = extensions({ hooks: () => hooks, placeholder: new Compartment(), placeholderText: "" });
const chip = (label: string): Chip => ({ label, sent: `@${label}`, reference: `@${label}`, icon: "icons/file.svg", image: null });
const labels = (s: EditorState) => s.field(chipField).map((p) => p.chip.label);

/** Run a history command on a state. */
function run(state: EditorState, command: typeof undo): EditorState {
  let out = state;
  command({ state, dispatch: (tr: Transaction) => (out = tr.state) });
  return out;
}

describe("the chip document", () => {
  const start = () => stateFor(concat(plain("x "), chipDraft(chip("a"), " y "), chipDraft(chip("b"), " z")), ext);

  it("keeps chips in step with edits", () => {
    let s = start();
    expect(labels(s)).toEqual(["a", "b"]);
    const first = s.doc.toString().indexOf(OBJ);
    s = s.update({ changes: { from: first, to: first + 1 } }).state;
    expect(labels(s)).toEqual(["b"]);
    s = s.update(replaceSpec(s, chipDraft(chip("new")), 0, 0)).state;
    expect(labels(s)).toEqual(["new", "b"]);
    expect(draftOf(s).text.split(OBJ).length - 1).toBe(2);
  });

  it("moves chips along with text typed before them", () => {
    let s = start();
    s = s.update({ changes: { from: 0, insert: "hello " } }).state;
    expect(s.field(chipField).every((p) => s.doc.sliceString(p.pos, p.pos + 1) === OBJ)).toBe(true);
    expect(labels(s)).toEqual(["a", "b"]);
  });

  it("brings chips back on undo, and takes them again on redo", () => {
    let s = start();
    s = s.update({ changes: { from: 0, to: s.doc.length }, userEvent: "delete" }).state;
    expect(labels(s)).toEqual([]);
    s = run(s, undo);
    expect(labels(s)).toEqual(["a", "b"]);
    expect(draftOf(s).chips.map((c) => c.label)).toEqual(["a", "b"]);
    s = run(s, redo);
    expect(labels(s)).toEqual([]);
    s = run(s, undo);
    expect(labels(s)).toEqual(["a", "b"]);
  });

  it("undoes an inserted chip, and redoes it", () => {
    let s = stateFor(plain("hi "), ext);
    s = s.update(replaceSpec(s, chipDraft(chip("c"), " "))).state;
    expect(labels(s)).toEqual(["c"]);
    s = run(s, undo);
    expect(s.doc.toString()).toBe("hi ");
    expect(labels(s)).toEqual([]);
    s = run(s, redo);
    expect(labels(s)).toEqual(["c"]);
  });

  it("drops object characters typed or pasted without a chip", () => {
    let s = stateFor(plain(""), ext);
    s = s.update({ changes: { from: 0, insert: `a${OBJ}b` }, userEvent: "input.paste" }).state;
    expect(s.doc.toString()).toBe("ab");
  });

  it("undoes typing a word at a time", () => {
    let s = stateFor(plain(""), ext);
    for (const c of "hi there") s = s.update({ changes: { from: s.doc.length, insert: c }, selection: { anchor: s.doc.length + 1 }, userEvent: "input.type" }).state;
    expect(s.doc.toString()).toBe("hi there");
    s = run(s, undo);
    expect(s.doc.toString()).toBe("hi ");
    s = run(s, undo);
    expect(s.doc.toString()).toBe("");
  });
});
