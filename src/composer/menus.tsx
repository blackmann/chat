// The lists over the composer while `@` or a leading `/` is typed
// (mentions.rs and commands.rs).
import { useEffect, useRef } from "react";
import { FileIcon, Icon, Spinner, useCover } from "../ui";
import type { Indexed } from "./fuzzy";

function useActiveInView(list: React.RefObject<HTMLDivElement | null>, active: number) {
  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);
}

interface MentionProps {
  items: Indexed[];
  active: number;
  /** No index for the project yet. */
  indexing: boolean;
  onPick: (index: number) => void;
}

export function MentionMenu({ items, active, indexing, onPick }: MentionProps) {
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useCover(box);
  useActiveInView(list, active);
  return (
    <div ref={box} className="composer-menu composer-mentions" role="listbox" onPointerDown={(e) => e.preventDefault()}>
      <div ref={list} className="composer-menu-rows" style={{ maxHeight: 260 }}>
        {!items.length && (
          <div className="composer-menu-empty">
            {indexing ? (
              <>
                <Spinner /> Indexing files…
              </>
            ) : (
              "No matching files or symbols"
            )}
          </div>
        )}
        {items.map((item, i) => (
          <div key={`${item.kind}:${item.path}:${item.label}:${item.detail}`} className="composer-menu-row" role="option" aria-selected={i === active} data-index={i} data-active={i === active || undefined} onClick={() => onPick(i)}>
            <span className="composer-menu-icon" data-symbol={item.symbol || undefined}>
              {item.symbol ? <Icon name="braces" size={13} /> : item.kind === "dir" ? <Icon name="folder" size={13} /> : <FileIcon path={item.path} size={13} />}
            </span>
            <span className={`composer-menu-text ${item.symbol ? "mono" : ""}`}>
              <span className="composer-menu-label">{item.label}</span>
              {item.detail && <span className="composer-menu-detail">{item.detail}</span>}
            </span>
            {item.symbol && <span className="composer-menu-kind">{item.kind}</span>}
          </div>
        ))}
      </div>
    </div>
  );
}

interface CommandProps {
  commands: [string, string][];
  active: number;
  onPick: (index: number) => void;
}

export function CommandMenu({ commands, active, onPick }: CommandProps) {
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useCover(box);
  useActiveInView(list, active);
  return (
    <div ref={box} className="composer-menu composer-commands" role="listbox" onPointerDown={(e) => e.preventDefault()}>
      <div ref={list} className="composer-menu-rows" style={{ maxHeight: 168 }}>
        {commands.map(([name, description], i) => (
          <div key={name} className="composer-menu-row composer-command-row" role="option" aria-selected={i === active} data-index={i} data-active={i === active || undefined} onClick={() => onPick(i)}>
            <span className="composer-command-name mono">/{name}</span>
            <span className="composer-command-description">{description}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
