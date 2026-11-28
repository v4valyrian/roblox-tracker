import { useId } from "react";

/** A metric name with a hover/focus explanation. `align` keeps edge tooltips on screen. */
export function Tip({ label, tip, align }: { label: React.ReactNode; tip: string; align?: "l" | "r" }) {
  const id = useId();
  return (
    <button type="button" className="tip" aria-describedby={id}>
      {label}
      <span className="tip-i" aria-hidden="true">
        i
      </span>
      <span role="tooltip" id={id} className={"tipbox" + (align ? " a" + align : "")}>
        {tip}
      </span>
    </button>
  );
}
