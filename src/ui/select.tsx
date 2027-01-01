import { Icon, type IconName } from "./icon";
import { MenuButton } from "./menu-button";
import type { ButtonSize, ButtonVariant } from "./button";
import type { MenuEntry } from "./menu";

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  detail?: string;
  description?: string;
  icon?: IconName;
  /** Preview the option in this font, for a font picker. */
  font?: string;
}

interface Props<T extends string> {
  value: T | null;
  options: SelectOption<T>[];
  onChange: (value: T) => void;
  placeholder?: string;
  /** Search the options, with this placeholder. */
  search?: string;
  /** The menu's width. */
  width?: number;
  size?: ButtonSize;
  variant?: ButtonVariant;
  disabled?: boolean;
  className?: string;
  "aria-label"?: string;
}

/** A button showing the choice, that opens a menu of the others with the choice checked. */
export function Select<T extends string>({ value, options, onChange, placeholder = "Choose…", search, width = 220, size = "sm", variant = "outline", disabled, className = "", ...rest }: Props<T>) {
  const current = options.find((option) => option.value === value);
  const entries = (): MenuEntry[] =>
    options.map((option) => ({
      label: option.label,
      detail: option.detail,
      description: option.description,
      icon: option.icon,
      font: option.font,
      checked: option.value === value,
      onSelect: () => onChange(option.value),
    }));
  return (
    <MenuButton
      entries={entries}
      search={search}
      width={width}
      size={size}
      variant={variant}
      disabled={disabled}
      className={`select ${className}`}
      aria-label={rest["aria-label"]}
      icon={current?.icon}
    >
      <span className="select-value" data-placeholder={current ? undefined : true} style={current?.font ? { fontFamily: current.font } : undefined}>
        {current?.label ?? placeholder}
      </span>
      <Icon name="chevrons-up-down" size={12} className="select-caret" />
    </MenuButton>
  );
}
