import { useEffect, useRef, useState } from "react";
import { CARD_GRACE } from "./cards";

export interface Card<T> {
  value: T;
  at: { x: number; y: number };
  key: string;
}

/**
 * A card that shows after the pointer rests on something for `delay`, and
 * lets go a moment after it leaves, unless it crosses over to the card.
 */
export function useCard<T>(delay: number) {
  const [card, setCard] = useState<Card<T> | null>(null);
  const state = useRef({ show: 0, close: 0, inCard: false, pending: null as string | null, shown: null as string | null });

  const hide = () => {
    const s = state.current;
    window.clearTimeout(s.show);
    window.clearTimeout(s.close);
    Object.assign(s, { pending: null, shown: null, inCard: false });
    setCard(null);
  };

  const closeSoon = () => {
    const s = state.current;
    if (s.inCard || !s.shown) return;
    window.clearTimeout(s.close);
    s.close = window.setTimeout(hide, CARD_GRACE);
  };

  /** The pointer is on `key`: show what `load` finds for it, after the delay. */
  const want = (key: string, at: { x: number; y: number }, load: () => Promise<T | null> | T | null) => {
    const s = state.current;
    if (s.shown === key) {
      window.clearTimeout(s.close);
      return;
    }
    if (s.pending === key) return;
    window.clearTimeout(s.show);
    s.pending = key;
    closeSoon();
    s.show = window.setTimeout(async () => {
      const value = await load();
      if (s.pending !== key || value === null) return;
      window.clearTimeout(s.close);
      s.shown = key;
      s.pending = null;
      setCard({ value, at, key });
    }, delay);
  };

  /** The pointer left what the card is about. */
  const leave = () => {
    const s = state.current;
    window.clearTimeout(s.show);
    s.pending = null;
    closeSoon();
  };

  const enterCard = () => {
    state.current.inCard = true;
    window.clearTimeout(state.current.close);
  };
  const leaveCard = () => {
    state.current.inCard = false;
    closeSoon();
  };

  useEffect(() => () => {
    window.clearTimeout(state.current.show);
    window.clearTimeout(state.current.close);
  }, []);

  return { card, want, leave, hide, enterCard, leaveCard };
}
