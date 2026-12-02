// The world's small proof marks: authored SVG strokes, one consistent hand.
// Pure components — safe in server and client components alike.

export function CrossMark({ className = "h-3 w-3" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className={`inline-block ${className}`}
      fill="none"
    >
      <path
        d="M 2.5 3 C 6 6.5 9.5 10 13.5 13.5 M 13 2.5 C 9.5 6.5 6 10 2.5 13"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

export function TickMark({
  className = "h-3.5 w-3.5",
}: {
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 18 16"
      className={`inline-block ${className}`}
      fill="none"
    >
      <path
        d="M 2 9.5 C 4.5 11 6 12.5 7 14 C 9 9.5 12.5 4.5 16 2"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// An editor's pencil, angled for the margin: shaft, tip, and a short base.
export function PencilMark({
  className = "h-3.5 w-3.5",
}: {
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 16"
      className={`inline-block ${className}`}
      fill="none"
    >
      <path
        d="M 3.1 12.9 L 3.8 10.4 C 6.1 7.9 8.5 5.5 11 3.2 C 11.8 3.8 12.5 4.5 13 5.3 C 10.7 7.8 8.3 10.2 5.7 12.4 Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// A waste bin: lid, handle, and a tapering body — the strike made literal.
export function TrashMark({
  className = "h-3.5 w-3.5",
}: {
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 18"
      className={`inline-block ${className}`}
      fill="none"
    >
      <path
        d="M 2.6 4.7 L 13.4 4.5 M 6.1 4.4 C 6.3 3.1 6.7 2.5 8 2.5 C 9.3 2.5 9.7 3.1 9.9 4.4 M 3.9 4.8 L 4.6 15.4 L 11.5 15.3 L 12.1 4.7 M 8 7.4 L 8 12.6"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// A disclosure caret: one angled stroke, pointing right; rotate to open.
export function CaretMark({ className = "h-3 w-3" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 12 14"
      className={`inline-block ${className}`}
      fill="none"
    >
      <path
        d="M 3.2 2.6 C 5.4 4.1 7.3 5.6 9 7 C 7.3 8.4 5.4 9.9 3.2 11.4"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// A directory: a folder drawn in two strokes — body and tab.
export function FolderMark({
  className = "h-3.5 w-3.5",
}: {
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 18 16"
      className={`inline-block ${className}`}
      fill="none"
    >
      <path
        d="M 2 4.5 C 2 3.4 2.6 2.6 3.6 2.6 L 6.8 2.7 L 8.6 4.6 L 14.4 4.7 C 15.4 4.7 16 5.4 16 6.4 L 15.9 11.6 C 15.9 12.7 15.3 13.4 14.3 13.4 L 3.7 13.3 C 2.7 13.3 2.1 12.6 2.1 11.6 Z"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// A document: a sheet with a turned corner and one line of set matter.
export function SheetMark({
  className = "h-3.5 w-3.5",
}: {
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 18"
      className={`inline-block ${className}`}
      fill="none"
    >
      <path
        d="M 3.1 2.2 L 9.6 2.1 L 13 5.5 L 12.9 15.6 L 3.2 15.7 Z M 9.5 2.3 L 9.6 5.6 L 12.8 5.6 M 5.6 10.2 L 10.4 10.1"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

// Two sheets, one atop the other — a copy in the making.
export function CopyMark({
  className = "h-3.5 w-3.5",
}: {
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 16 18"
      className={`inline-block ${className}`}
      fill="none"
    >
      <path
        d="M 5.9 4.9 L 5.8 2.6 L 13.3 2.5 L 13.4 11.6 L 11 11.7 M 2.7 5.4 L 10.1 5.3 L 10.3 15.3 L 2.9 15.4 Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

export function ArrowMark({ className = "h-3 w-4" }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 14"
      className={`inline-block ${className}`}
      fill="none"
    >
      <path
        d="M 2 7 H 16 M 11 2.5 L 17 7 L 11 11.5"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
