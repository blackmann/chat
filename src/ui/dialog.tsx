import { AnimatePresence, motion } from "motion/react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Button, type ButtonVariant } from "./button";
import { useCover } from "./cover";
import { useEscape } from "./escape";
import { overlayRoot } from "./overlays";
import { listStore } from "./store";
import { TextInput } from "./text-input";

export interface DialogProps {
  open: boolean;
  /** Escape, or a press on the scrim when `dismissable`. */
  onClose: () => void;
  title: ReactNode;
  detail?: ReactNode;
  children?: ReactNode;
  /** The buttons, laid out at the foot. */
  actions?: ReactNode;
  /** Buttons at the foot's start, apart from the rest: "Don't Save". */
  aside?: ReactNode;
  width?: number;
  /** Closes on a press outside it. */
  dismissable?: boolean;
}

/** A modal in the window, over everything, as the system's alerts were. */
export function Dialog({ open, ...props }: DialogProps) {
  return createPortal(<AnimatePresence>{open && <Panel {...props} />}</AnimatePresence>, overlayRoot());
}

function Panel({ onClose, title, detail, children, actions, aside, width = 340, dismissable }: Omit<DialogProps, "open">) {
  const scrim = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const id = useId();
  // Over the whole window: nothing under a modal takes clicks, not even a page.
  useCover(scrim);
  useEscape(onClose);

  useEffect(() => {
    const returnTo = document.activeElement as HTMLElement | null;
    const first = panel.current?.querySelector<HTMLElement>("input, textarea, [data-default]") ?? panel.current?.querySelector<HTMLElement>("button");
    first?.focus();
    return () => returnTo?.focus?.({ preventScroll: true });
  }, []);

  // Tab stays inside.
  const trap = (event: KeyboardEvent) => {
    if (event.key !== "Tab") return;
    const all = [...panel.current!.querySelectorAll<HTMLElement>("button:not(:disabled), input, textarea, [tabindex='0']")];
    if (!all.length) return;
    const at = all.indexOf(document.activeElement as HTMLElement);
    const next = event.shiftKey ? (at <= 0 ? all.length - 1 : at - 1) : at === all.length - 1 ? 0 : at + 1;
    event.preventDefault();
    all[next].focus();
  };

  return (
    <motion.div
      ref={scrim}
      className="dialog-scrim"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16 }}
      onPointerDown={(event) => {
        if (dismissable && event.target === event.currentTarget) onClose();
      }}
    >
      <motion.div
        ref={panel}
        className="dialog"
        role="alertdialog"
        aria-modal
        aria-labelledby={`${id}-title`}
        aria-describedby={detail ? `${id}-detail` : undefined}
        style={{ width }}
        initial={{ opacity: 0, scale: 0.96, y: 6 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.12 } }}
        transition={{ type: "spring", stiffness: 520, damping: 34 }}
        onKeyDown={trap}
      >
        <h2 id={`${id}-title`} className="dialog-title">
          {title}
        </h2>
        {detail && (
          <p id={`${id}-detail`} className="dialog-detail">
            {detail}
          </p>
        )}
        {children}
        {(actions || aside) && (
          <div className="dialog-actions">
            {aside && <div className="dialog-aside">{aside}</div>}
            {actions}
          </div>
        )}
      </motion.div>
    </motion.div>
  );
}

// ── Asking from anywhere ────────────────────────────────────────────────────

export interface Choice<T> {
  label: string;
  value: T;
  variant?: ButtonVariant;
  /** What Enter picks. */
  default?: boolean;
  /** Set apart at the start, as "Don't Save" is. */
  aside?: boolean;
}

interface Asking {
  id: number;
  title: string;
  detail?: string;
  choices: Choice<unknown>[];
  /** Asks for text as well, starting from this. */
  input?: { value: string; placeholder?: string };
  resolve: (answer: { value: unknown; text: string } | null) => void;
}

const asking = listStore<Asking>();
let count = 0;

function open(question: Omit<Asking, "id" | "resolve">) {
  return new Promise<{ value: unknown; text: string } | null>((resolve) => {
    const id = ++count;
    asking.set([
      ...asking.get(),
      {
        ...question,
        id,
        resolve: (answer) => {
          asking.set(asking.get().filter((a) => a.id !== id));
          resolve(answer);
        },
      },
    ]);
  });
}

/**
 * Ask with buttons; resolves to the chosen one's value, or null for Cancel
 * or Escape.
 */
export async function ask<T>(question: { title: string; detail?: string; choices: Choice<T>[]; cancel?: string | false }): Promise<T | null> {
  const choices: Choice<unknown>[] = [...question.choices];
  // Cancel sits just before the last choice, the one that goes ahead.
  if (question.cancel !== false) choices.splice(Math.max(0, choices.length - 1), 0, { label: question.cancel ?? "Cancel", value: null });
  const answer = await open({ title: question.title, detail: question.detail, choices });
  return (answer?.value ?? null) as T | null;
}

/** Ask before going ahead: "Move to Trash" or Cancel. */
export async function confirm(question: { title: string; detail?: string; action: string; danger?: boolean; cancel?: string }): Promise<boolean> {
  const answer = await ask({
    title: question.title,
    detail: question.detail,
    cancel: question.cancel,
    choices: [{ label: question.action, value: true, variant: question.danger ? "danger" : "primary", default: true }],
  });
  return answer === true;
}

/** Ask for a line of text; null when cancelled. */
export async function prompt(question: { title: string; detail?: string; value?: string; placeholder?: string; action?: string }): Promise<string | null> {
  const answer = await open({
    title: question.title,
    detail: question.detail,
    input: { value: question.value ?? "", placeholder: question.placeholder },
    choices: [
      { label: "Cancel", value: null },
      { label: question.action ?? "OK", value: true, variant: "primary", default: true },
    ],
  });
  return answer?.value ? answer.text : null;
}

/** The dialogs asked for with `ask`, `confirm` and `prompt`. Mounted once, by `Overlays`. */
export function DialogLayer() {
  const all = asking.use();
  return (
    <>
      {all.map((question) => (
        <Question key={question.id} question={question} />
      ))}
    </>
  );
}

function Question({ question }: { question: Asking }) {
  const [text, setText] = useState(question.input?.value ?? "");
  const pick = (value: unknown) => question.resolve(value === null ? null : { value, text });
  const button = (choice: Choice<unknown>, index: number) => (
    <Button
      key={index}
      size="lg"
      variant={choice.variant ?? "secondary"}
      data-default={choice.default || undefined}
      disabled={!!question.input && choice.value !== null && !text.trim()}
      onClick={() => pick(choice.value)}
    >
      {choice.label}
    </Button>
  );
  return (
    <Dialog
      open
      onClose={() => question.resolve(null)}
      title={question.title}
      detail={question.detail}
      aside={question.choices.some((c) => c.aside) ? question.choices.map((c, i) => c.aside && button(c, i)) : undefined}
      actions={question.choices.map((c, i) => !c.aside && button(c, i))}
    >
      {question.input && (
        <form
          className="dialog-field"
          onSubmit={(event) => {
            event.preventDefault();
            if (text.trim()) pick(question.choices.find((c) => c.default)?.value ?? true);
          }}
        >
          <TextInput value={text} placeholder={question.input.placeholder} onChange={(event) => setText(event.target.value)} autoFocus size="md" />
        </form>
      )}
    </Dialog>
  );
}
