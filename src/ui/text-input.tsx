import { useRef, type InputHTMLAttributes, type Ref } from "react";
import { Icon } from "./icon";

type Size = "sm" | "md";

export interface TextInputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "size"> {
  ref?: Ref<HTMLInputElement>;
  /** 24 or 30px tall. */
  size?: Size;
  /** Mono, for names of branches and paths. */
  mono?: boolean;
  /** Without a border or fill, for fields inside something else, as a menu's search. */
  plain?: boolean;
}

export function TextInput({ size = "sm", mono, plain, className = "", ...rest }: TextInputProps) {
  return (
    <input
      spellCheck={false}
      autoComplete="off"
      {...rest}
      className={`text-input ${mono ? "mono" : ""} ${className}`}
      data-size={size}
      data-plain={plain || undefined}
    />
  );
}

export interface SearchInputProps extends Omit<TextInputProps, "value" | "onChange"> {
  value: string;
  onChange: (value: string) => void;
}

/** A search field: a glass before it, and a clear button once there's something to clear. */
export function SearchInput({ value, onChange, size = "sm", plain, className = "", ref, onKeyDown, ...rest }: SearchInputProps) {
  const input = useRef<HTMLInputElement | null>(null);
  return (
    <div className={`search-input ${className}`} data-size={size} data-plain={plain || undefined}>
      <Icon name="search" size={14} className="search-input-icon" />
      <input
        ref={(element) => {
          input.current = element;
          if (typeof ref === "function") ref(element);
          else if (ref) ref.current = element;
        }}
        type="text"
        spellCheck={false}
        autoComplete="off"
        {...rest}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          // Escape clears first, and only an empty field passes it on.
          if (event.key === "Escape" && value && !event.defaultPrevented) {
            event.preventDefault();
            event.stopPropagation();
            onChange("");
          }
        }}
      />
      {value && (
        <button
          type="button"
          className="search-input-clear"
          aria-label="Clear"
          tabIndex={-1}
          onClick={() => {
            onChange("");
            input.current?.focus();
          }}
        >
          <Icon name="x" size={12} />
        </button>
      )}
    </div>
  );
}
