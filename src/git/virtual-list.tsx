import { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from "react";

export interface VirtualListHandle {
  /** Bring a row into the middle of the view. */
  center: (index: number) => void;
}

/**
 * Rows of one height, only those in view drawn, as GPUI's uniform_list: the
 * commit graph's thousands of commits and a conflicted file's lines.
 */
export function VirtualList({
  ref,
  count,
  rowHeight,
  row,
  overscan = 8,
  className = "",
  children,
}: {
  ref?: Ref<VirtualListHandle>;
  count: number;
  rowHeight: number;
  row: (index: number) => ReactNode;
  overscan?: number;
  className?: string;
  /** Drawn over the list, such as fades. */
  children?: ReactNode;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 600 });
  useLayoutEffect(() => {
    const el = scroller.current!;
    const measure = () => setView({ top: el.scrollTop, height: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useImperativeHandle(ref, () => ({
    center: (index: number) => {
      const el = scroller.current;
      if (el) el.scrollTop = Math.max(0, index * rowHeight - (el.clientHeight - rowHeight) / 2);
    },
  }));
  // A shorter list than the view was scrolled in: keep inside it.
  useEffect(() => {
    const el = scroller.current;
    if (el && el.scrollTop > count * rowHeight) el.scrollTop = 0;
  }, [count, rowHeight]);
  const first = Math.max(0, Math.floor(view.top / rowHeight) - overscan);
  const last = Math.min(count, Math.ceil((view.top + view.height) / rowHeight) + overscan);
  const rows: ReactNode[] = [];
  for (let i = first; i < last; i++) rows.push(row(i));
  return (
    <div className={`virtual-list ${className}`}>
      <div ref={scroller} className="virtual-list-scroller" onScroll={(e) => setView({ top: e.currentTarget.scrollTop, height: e.currentTarget.clientHeight })}>
        <div style={{ height: count * rowHeight, position: "relative" }}>
          <div style={{ position: "absolute", top: first * rowHeight, left: 0, right: 0 }}>{rows}</div>
        </div>
      </div>
      {children}
    </div>
  );
}
