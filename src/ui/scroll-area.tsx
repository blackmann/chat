import { useLayoutEffect, useRef, useState, type HTMLAttributes, type Ref } from "react";

interface Props extends HTMLAttributes<HTMLDivElement> {
  ref?: Ref<HTMLDivElement>;
  /** How tall the fades are: a list's 24px, or a page of reading's 48. */
  fade?: "list" | "page" | number;
  /** What's behind it, for the fades to dissolve into; the chrome's colour by default. */
  page?: string;
}

const FADES = { list: 24, page: 48 };

/**
 * Something that scrolls up and down, dissolving into the page along the
 * edge where more is out of view. Each fade comes in with the distance
 * scrolled past its edge, so a list that fits, or sits at an end, shows that
 * end whole.
 */
export function ScrollArea({ ref, fade = "list", page = "var(--chrome)", className = "", style, children, onScroll, ...rest }: Props) {
  const scroller = useRef<HTMLDivElement | null>(null);
  const [hidden, setHidden] = useState({ above: 0, below: 0 });
  const size = typeof fade === "number" ? fade : FADES[fade];

  const measure = () => {
    const element = scroller.current;
    if (!element) return;
    const above = element.scrollTop;
    const below = Math.max(0, element.scrollHeight - element.clientHeight - element.scrollTop);
    setHidden((now) => (now.above === above && now.below === below ? now : { above, below }));
  };

  useLayoutEffect(() => {
    const element = scroller.current!;
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    return () => observer.disconnect();
  }, []);

  return (
    <div className={`scroll-area ${className}`} style={{ ...style, ["--fade-page" as string]: page, ["--fade-size" as string]: `${size}px` }}>
      <div
        {...rest}
        ref={(element) => {
          scroller.current = element;
          if (typeof ref === "function") ref(element);
          else if (ref) ref.current = element;
        }}
        className="scroll-area-viewport"
        onScroll={(event) => {
          measure();
          onScroll?.(event);
        }}
      >
        {children}
      </div>
      <div className="scroll-fade" data-edge="top" style={{ opacity: Math.min(1, hidden.above / size) }} />
      <div className="scroll-fade" data-edge="bottom" style={{ opacity: Math.min(1, hidden.below / size) }} />
    </div>
  );
}
