import type { ReactNode } from "react";

// One shape for everything in the reading margin: a small label over a
// hairline, then plain content at a single size. Contents, history, comments,
// project and sharing all use it, so the rail reads as one apparatus.
export function RailSection({
  label,
  children,
  as: Tag = "section",
  ...rest
}: {
  label: string;
  children: ReactNode;
  as?: "section" | "nav";
  "aria-label"?: string;
}) {
  return (
    <Tag {...rest}>
      <p className="slug border-b border-rule pb-2">{label}</p>
      <div className="mt-3 flex flex-col gap-1.5 text-sm leading-snug">
        {children}
      </div>
    </Tag>
  );
}
