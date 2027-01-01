import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { Button } from "./button";
import { useCover, refreshCovers } from "./cover";
import { Icon } from "./icon";
import { listStore } from "./store";

/*
 * Short notices that float at the foot of the window and go away on their
 * own, as toast.rs showed them: 340px cards, 8 seconds each, held while the
 * pointer rests on one.
 */

/** How long a toast stays when the pointer isn't on it. */
const SHOW_FOR = 8000;

/** Whether it reports something that went well or something that didn't; neither shows no mark. */
export type ToastTone = "done" | "failed" | "neutral";

export interface ToastAction {
  label: string;
  onSelect: () => void;
}

export interface ToastOptions {
  title: string;
  detail?: string;
  tone?: ToastTone;
  actions?: ToastAction[];
  /** In milliseconds; 0 keeps it until it's closed. */
  duration?: number;
}

interface Shown extends ToastOptions {
  id: number;
}

const toasts = listStore<Shown>();
let count = 0;

/** Show a toast; returns its id, for `dismissToast`. */
export function toast(options: ToastOptions): number {
  const id = ++count;
  toasts.set([...toasts.get(), { ...options, id }]);
  return id;
}

export function dismissToast(id: number) {
  toasts.set(toasts.get().filter((t) => t.id !== id));
}

/** The toasts on show, newest at the foot. Mounted once, by `Overlays`. */
export function ToastLayer() {
  const all = toasts.use();
  const stack = useRef<HTMLDivElement>(null);
  useCover(stack, all.length > 0);
  return (
    <div ref={stack} className="toasts" aria-live="polite">
      <AnimatePresence initial={false}>
        {all.map((shown) => (
          <Toast key={shown.id} toast={shown} />
        ))}
      </AnimatePresence>
    </div>
  );
}

function Toast({ toast }: { toast: Shown }) {
  const [hovered, setHovered] = useState(false);
  // Its time ran out while the pointer was on it: it goes when the pointer leaves.
  const [expired, setExpired] = useState(false);
  const close = () => dismissToast(toast.id);
  const duration = toast.duration ?? SHOW_FOR;

  useEffect(() => {
    if (!duration) return;
    const timer = window.setTimeout(() => setExpired(true), duration);
    return () => window.clearTimeout(timer);
  }, [duration]);
  useEffect(() => {
    if (expired && !hovered) close();
  }, [expired, hovered]);

  return (
    <motion.div
      layout
      initial={{ opacity: 0, y: 12, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.14 } }}
      transition={{ type: "spring", stiffness: 480, damping: 36 }}
      onAnimationComplete={refreshCovers}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <ToastCard {...toast} onClose={close} />
    </motion.div>
  );
}

/** A toast's card, standing still: what the stack shows, and what a gallery can. */
export function ToastCard({ title, detail, tone = "neutral", actions, onClose }: ToastOptions & { onClose: () => void }) {
  return (
    <div className="toast" data-tone={tone} role={tone === "failed" ? "alert" : "status"}>
      {tone !== "neutral" && <Icon name={tone === "done" ? "circle-check" : "circle-x"} className="toast-mark" />}
      <div className="toast-body">
        <div className="toast-title">{title}</div>
        {detail && <div className="toast-detail">{detail}</div>}
        {!!actions?.length && (
          <div className="toast-actions">
            {actions.map((action) => (
              <Button
                key={action.label}
                variant="outline"
                size="xs"
                onClick={() => {
                  onClose();
                  action.onSelect();
                }}
              >
                {action.label}
              </Button>
            ))}
          </div>
        )}
      </div>
      <Button variant="ghost" size="xs" icon="x" aria-label="Close" className="toast-close" onClick={onClose} />
    </div>
  );
}
