// Question cards (ask.rs and transcript.rs's `ask_block`): the agent's
// questions, one-of and many-of choices, yes or no, and typed answers, sent
// together, from the keyboard or by pointer. Once settled, the answers given.
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { ipc as backend, useThread, type Ask, type Block, type QuestionKind, type ThreadId } from "../ipc";
import { Icon, isMac, keys } from "../ui";
import { composerBus } from "./bus";


/** Typed answers and errors, by card, kept while a card scrolls away. */
const typedAnswers = new Map<string, string>();
const errors = new Map<string, string>();
/** Cards seen waiting, so a new one takes the keys once. */
const seen = new Set<string>();
/** Threads whose chat is up, with what was waiting when it came up already seen. */
const primed = new Set<ThreadId>();

/** The chat shows `thread`, its blocks read in: questions already waiting don't
 *  take the keys, only one that arrives while it shows does (the old app's Event::Ask). */
export function primeAsks(thread: ThreadId, blocks: Block[]) {
  primed.add(thread);
  for (const b of blocks) if (typeof b === "object" && "Ask" in b && b.Ask.outcome === null) seen.add(`${thread}:${b.Ask.id}`);
}

/** The chat no longer shows `thread`. */
export const unprimeAsks = (thread: ThreadId) => void primed.delete(thread);

function choiceValues(kind: QuestionKind): string[] {
  if (kind === "Yes") return ["true", "false"];
  if (typeof kind === "object" && "Single" in kind) return kind.Single.map((c) => c.value);
  if (typeof kind === "object" && "Multi" in kind) return kind.Multi.map((c) => c.value);
  return [];
}
const isTyped = (kind: QuestionKind) => kind === "Text" || (typeof kind === "object" && "Number" in kind);

/** The thread's first unanswered set of questions: the one that takes keys. */
export function waitingAsk(blocks: Block[]): Ask | null {
  for (const b of blocks) if (typeof b === "object" && "Ask" in b && b.Ask.outcome === null) return b.Ask;
  return null;
}

/** A choice's mark: round for pick-one, square for pick-any. */
function Mark({ square, on }: { square: boolean; on: boolean }) {
  return (
    <span className="chat-pick-mark" data-square={square || undefined} data-on={on || undefined}>
      {on && (square ? <Icon name="check" size={10} /> : <span className="chat-pick-dot" />)}
    </span>
  );
}

/** "Question: answer", the question muted; a long question goes above its answer. */
function Pair({ name, answer }: { name: string; answer: string }) {
  if ([...name].length > 32)
    return (
      <div className="chat-ask-pair-col">
        <div style={{ color: "var(--muted)" }}>{name}</div>
        <div>{answer}</div>
      </div>
    );
  return (
    <div className="chat-ask-pair">
      <span style={{ color: "var(--muted)", flexShrink: 0 }}>{`${name}:`}</span>
      <span style={{ flex: 1, minWidth: 0 }}>{answer}</span>
    </div>
  );
}

export function AskCard({ ask, thread }: { ask: Ask; thread: ThreadId | null }) {
  const view = useThread(thread);
  const keyed = !!view && waitingAsk(view.blocks)?.id === ask.id;
  const id = `${thread}:${ask.id}`;
  const card = useRef<HTMLDivElement>(null);
  const inputs = useRef(new Map<string, HTMLInputElement>());
  const [cursor, setCursor] = useState<[number, number]>([0, 0]);
  const [focused, setFocused] = useState(false);
  const [, redraw] = useState(0);
  const error = errors.get(id);

  const message = (
    <div className="chat-ask-head">
      <span className="chat-ask-icon" style={{ color: ask.outcome === null ? "var(--blue)" : "var(--quiet)" }}>
        <Icon name="message" />
      </span>
      <div className="chat-ask-message" data-settled={ask.outcome !== null || undefined}>
        {ask.message}
      </div>
    </div>
  );

  // A new card waiting takes the keys, unless a message is being typed.
  useEffect(() => {
    if (!keyed || thread === null || !primed.has(thread) || seen.has(id)) return;
    seen.add(id);
    const active = document.activeElement;
    const typing = composerBus.draft(thread).text.trim() !== "" && active instanceof HTMLElement && active.isContentEditable;
    if (!typing) start(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [keyed]);

  if (ask.outcome !== null) {
    const outcome = ask.outcome;
    if (typeof outcome === "object" && outcome.Answered.length) {
      const answers = outcome.Answered;
      return (
        <div className="card chat-card">
          <div className="chat-ask-body">
            {message}
            <div className="chat-ask-answers">
              {answers.map(([name, answer], i) => (
                <div key={i} className="chat-ask-answer">
                  {/* A lone question named by its prompt is already the heading. */}
                  {answers.length === 1 && name.trim() === ask.message.trim() ? <div>{answer}</div> : <Pair name={name} answer={answer} />}
                </div>
              ))}
            </div>
          </div>
        </div>
      );
    }
    const said = typeof outcome === "object" ? "Sent with no answers" : outcome;
    return (
      <div className="card chat-card">
        <div className="chat-ask-body">
          {message}
          <div className="chat-label chat-ask-indent">{said}</div>
        </div>
      </div>
    );
  }

  const questions = ask.questions;
  const places: [number, number][] = questions.flatMap((q, qi) => Array.from({ length: Math.max(1, choiceValues(q.kind).length) }, (_, c) => [qi, c] as [number, number]));
  const clamp = ([q, c]: [number, number]): [number, number] => {
    const question = Math.min(q, questions.length - 1);
    return [question, Math.min(c, Math.max(0, choiceValues(questions[question].kind).length - 1))];
  };
  const at = clamp(cursor);

  /** Keys to question `q`: its picked choice, or its first, or its input. */
  function start(q: number) {
    const question = questions[q];
    if (!question) return;
    const picked = ask.picks[question.field]?.[0];
    const values = choiceValues(question.kind);
    const c = Math.max(0, picked ? values.indexOf(picked) : 0);
    setCursor([q, c]);
    focusAt(q);
  }
  function focusAt(q: number) {
    const input = inputs.current.get(questions[q].field);
    if (input && isTyped(questions[q].kind)) input.focus();
    else card.current?.focus();
  }
  const pick = (field: string, value: string) => {
    if (thread === null) return;
    errors.delete(id);
    backend.askPick(thread, ask.id, field, value).catch(() => {});
  };
  const reply = async (skip: boolean) => {
    if (thread === null) return false;
    const typed: Record<string, string> = {};
    for (const q of questions) if (isTyped(q.kind)) typed[q.field] = typedAnswers.get(`${id}:${q.field}`) ?? "";
    try {
      await backend.askReply(thread, ask.id, typed, skip);
      errors.delete(id);
      for (const q of questions) typedAnswers.delete(`${id}:${q.field}`);
      return true;
    } catch (e) {
      errors.set(id, String(e));
      redraw((n) => n + 1);
      return false;
    }
  };
  /** Send or skip; then the next waiting card, or the composer. */
  const finish = async (skip: boolean) => {
    if (!(await reply(skip)) || thread === null) return;
    // The next card, once the patch draws it, takes the keys by itself; with none, the composer.
    window.setTimeout(() => {
      const next = document.querySelector<HTMLElement>(`[data-ask-keyed="${thread}"]`);
      if (next && next !== card.current) next.focus();
      else composerBus.focus(thread);
    }, 60);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!keyed) return;
    const inInput = event.target !== card.current;
    const secondary = isMac ? event.metaKey : event.ctrlKey;
    if (event.key === "Enter" && secondary) {
      event.preventDefault();
      void finish(false);
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      void finish(true);
    } else if (event.key === "Tab") {
      event.preventDefault();
      const q = inInput ? questions.findIndex((q) => inputs.current.get(q.field) === event.target) : at[0];
      const from = q < 0 ? at[0] : q;
      const n = questions.length;
      start(event.shiftKey ? (from + n - 1) % n : (from + 1) % n);
    } else if (inInput) {
      // Arrows and Space inside a typed answer stay the input's.
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const i = Math.max(0, places.findIndex(([q, c]) => q === at[0] && c === at[1]));
      const to = places[event.key === "ArrowDown" ? Math.min(i + 1, places.length - 1) : Math.max(0, i - 1)];
      setCursor(to);
      focusAt(to[0]);
    } else if (event.key === " " || event.key === "Enter") {
      event.preventDefault();
      const q = questions[at[0]];
      const value = choiceValues(q.kind)[at[1]];
      if (value !== undefined) pick(q.field, value);
    }
  };

  const several = questions.length > 1;
  const showCursor = keyed && focused;
  return (
    <div
      ref={card}
      className="card chat-card chat-ask"
      data-waiting
      data-ask-keyed={keyed ? String(thread) : undefined}
      tabIndex={keyed ? 0 : undefined}
      onKeyDown={onKeyDown}
      onFocus={() => setFocused(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setFocused(false)}
    >
      <div className="chat-ask-body">
        {message}
        {questions.map((q, qi) => {
          const picked = ask.picks[q.field] ?? [];
          const choiceKind = !isTyped(q.kind);
          return (
            <div key={q.field} className="chat-ask-question">
              <div className="chat-ask-heading">
                {q.title && <span style={{ fontWeight: "var(--ui-medium)" }}>{q.title}</span>}
                {q.required && <span style={{ color: "var(--quiet)" }}>required</span>}
              </div>
              {q.prompt && choiceKind && (several || !q.title) && <div className="chat-ask-prompt">{q.prompt}</div>}
              {typeof q.kind === "object" && ("Single" in q.kind || "Multi" in q.kind) &&
                ("Single" in q.kind ? q.kind.Single : q.kind.Multi).map((choice, n) => {
                  const on = picked.includes(choice.value);
                  const multi = "Multi" in (q.kind as object);
                  return (
                    <div
                      key={choice.value}
                      className="chat-choice"
                      data-on={on || undefined}
                      data-here={(showCursor && at[0] === qi && at[1] === n) || undefined}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setCursor([qi, n]);
                        if (keyed) card.current?.focus();
                        pick(q.field, choice.value);
                      }}
                    >
                      <span className="chat-choice-mark">
                        <Mark square={multi} on={on} />
                      </span>
                      <div className="chat-choice-text">
                        {choice.label}
                        {choice.description && <div className="chat-choice-detail">{choice.description}</div>}
                      </div>
                    </div>
                  );
                })}
              {q.kind === "Yes" && (
                <div className="chat-actions">
                  {(
                    [
                      ["true", "Yes"],
                      ["false", "No"],
                    ] as const
                  ).map(([value, name], n) => (
                    <button
                      key={value}
                      type="button"
                      className="chat-button chat-yes"
                      data-on={picked.includes(value) || undefined}
                      data-here={(showCursor && at[0] === qi && at[1] === n) || undefined}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        setCursor([qi, n]);
                        if (keyed) card.current?.focus();
                        pick(q.field, value);
                      }}
                    >
                      <Mark square={false} on={picked.includes(value)} />
                      {name}
                    </button>
                  ))}
                </div>
              )}
              {isTyped(q.kind) && (
                <div className="chat-ask-input">
                  <input
                    ref={(el) => {
                      if (el) inputs.current.set(q.field, el);
                      else inputs.current.delete(q.field);
                    }}
                    type="text"
                    inputMode={typeof q.kind === "object" && "Number" in q.kind ? "decimal" : undefined}
                    spellCheck={false}
                    placeholder={q.prompt ?? "Type an answer…"}
                    defaultValue={typedAnswers.get(`${id}:${q.field}`) ?? ""}
                    onChange={(e) => {
                      typedAnswers.set(`${id}:${q.field}`, e.target.value);
                      if (errors.delete(id)) redraw((n) => n + 1);
                    }}
                    onFocus={() => setCursor([qi, 0])}
                    onKeyDown={(e) => {
                      const secondary = isMac ? e.metaKey : e.ctrlKey;
                      if (e.key === "Enter" && !secondary && !e.nativeEvent.isComposing) {
                        e.preventDefault();
                        e.stopPropagation();
                        void finish(false);
                      }
                    }}
                  />
                </div>
              )}
            </div>
          );
        })}
        {error && <div className="chat-ask-error">{error}</div>}
        <div className="chat-ask-buttons">
          <button type="button" className="chat-button" data-primary onClick={() => void finish(false)}>
            Submit
          </button>
          <button type="button" className="chat-button" onClick={() => void finish(true)}>
            Skip
          </button>
          {keyed && (
            <>
              <span style={{ flex: 1 }} />
              <span className="chat-label" style={{ color: "var(--quiet)" }}>{`↑↓ choose · Space pick · Tab next · ${keys("secondary-enter")} send · Esc skip`}</span>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
