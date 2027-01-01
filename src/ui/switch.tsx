interface Props {
  checked: boolean;
  onChange: (checked: boolean) => void;
  disabled?: boolean;
  /** 28×16 small, or GPUI's usual 36×20. */
  size?: "sm" | "md";
  label?: string;
  "aria-label"?: string;
}

/** A switch, blue when on; the thumb springs across. */
export function Switch({ checked, onChange, disabled, size = "md", label, ...rest }: Props) {
  const control = (
    <button
      type="button"
      role="switch"
      className="switch"
      data-size={size}
      aria-checked={checked}
      aria-label={rest["aria-label"]}
      disabled={disabled}
      onClick={() => onChange(!checked)}
    >
      <span className="switch-thumb" />
    </button>
  );
  if (!label) return control;
  return (
    <label className="switch-label" data-disabled={disabled || undefined}>
      {control}
      <span>{label}</span>
    </label>
  );
}
