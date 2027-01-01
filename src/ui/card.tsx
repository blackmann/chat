import type { HTMLAttributes, Ref } from "react";

/** A bordered box on the page's colour, its corners rounded and contents clipped to them. */
export function Card({ className = "", ...rest }: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> }) {
  return <div {...rest} className={`card ${className}`} />;
}
