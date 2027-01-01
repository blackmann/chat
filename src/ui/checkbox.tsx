import { Icon } from "./icon";

interface Props {
  /** "mixed" for some of several. */
  checked: boolean | "mixed";
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  label?: string;
  "aria-label"?: string;
}

export function Checkbox({ checked, onChange, disabled, label, ...rest }: Props) {
  const box = (
    <button
      type="button"
      role="checkbox"
      className="checkbox"
      aria-checked={checked}
      aria-label={rest["aria-label"]}
      disabled={disabled}
      onClick={() => onChange(checked !== true)}
    >
      {checked === true && <Icon name="check" size={11} />}
      {checked === "mixed" && <Icon name="minus" size={11} />}
    </button>
  );
  if (!label) return box;
  return (
    <label className="checkbox-label" data-disabled={disabled || undefined}>
      {box}
      <span>{label}</span>
    </label>
  );
}
