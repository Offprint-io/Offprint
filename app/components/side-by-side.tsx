import type { BlockStyle, DiffBlock, WordPart } from "@/lib/diff";

// Before and after, side by side: the earlier revision on the left, the
// newer one on the right, passage by passage. Inside a reworded passage the
// exact words that changed are tinted — struck on the left, underlined in
// the author's ink on the right. Unchanged stretches fold into a <details>
// (no JavaScript, like every reading surface). On narrow screens each pair
// stacks: before above after.

type Row =
  | { kind: "pair"; left: Cell | null; right: Cell | null; changed: boolean }
  | { kind: "fold"; rows: Row[] };

type Cell = { style: BlockStyle; parts: WordPart[] };

const whole = (
  text: string,
  style: BlockStyle,
  mark?: "added" | "removed",
): Cell => ({
  style,
  parts: [
    {
      text,
      ...(mark === "added" ? { added: true as const } : {}),
      ...(mark === "removed" ? { removed: true as const } : {}),
    },
  ],
});

// Turn diff blocks into rows. A removal followed directly by an addition is
// one replaced passage, so it shares a row.
function toRows(blocks: DiffBlock[]): Row[] {
  const rows: Row[] = [];
  for (let i = 0; i < blocks.length; i++) {
    const b = blocks[i];
    if (b.kind === "same") {
      rows.push({
        kind: "pair",
        left: whole(b.text, b.style),
        right: whole(b.text, b.style),
        changed: false,
      });
    } else if (b.kind === "changed") {
      rows.push({
        kind: "pair",
        left: { style: b.style, parts: b.parts.filter((p) => !p.added) },
        right: { style: b.style, parts: b.parts.filter((p) => !p.removed) },
        changed: true,
      });
    } else if (b.kind === "removed") {
      const next = blocks[i + 1];
      if (next?.kind === "added") {
        rows.push({
          kind: "pair",
          left: whole(b.text, b.style, "removed"),
          right: whole(next.text, next.style, "added"),
          changed: true,
        });
        i++;
      } else {
        rows.push({
          kind: "pair",
          left: whole(b.text, b.style, "removed"),
          right: null,
          changed: true,
        });
      }
    } else {
      rows.push({
        kind: "pair",
        left: null,
        right: whole(b.text, b.style, "added"),
        changed: true,
      });
    }
  }
  return rows;
}

// Keep one unchanged row of context around each change; fold the rest.
function fold(rows: Row[]): Row[] {
  const changed = (i: number) =>
    rows[i]?.kind === "pair" && (rows[i] as { changed: boolean }).changed;
  const out: Row[] = [];
  let run: Row[] = [];
  const flush = () => {
    if (run.length) out.push({ kind: "fold", rows: run });
    run = [];
  };
  rows.forEach((row, i) => {
    const context = changed(i - 1) || changed(i + 1);
    if (row.kind === "pair" && !row.changed && !context) {
      run.push(row);
      return;
    }
    flush();
    out.push(row);
  });
  flush();
  return out;
}

function CellView({
  cell,
  side,
}: {
  cell: Cell | null;
  side: "before" | "after";
}) {
  if (!cell) {
    return (
      <div className={`sbs-cell sbs-${side} sbs-empty`}>
        <span className="slug">
          {side === "before" ? "Not in the earlier revision" : "Removed"}
        </span>
      </div>
    );
  }
  const Tag = cell.style === "code" ? "pre" : "p";
  return (
    <div className={`sbs-cell sbs-${side}`}>
      <Tag className={`sbs-text sbs-${cell.style}`}>
        {cell.parts.map((p, i) =>
          p.added ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: parts are a fixed in-order slicing of one string
            <ins key={i}>{p.text}</ins>
          ) : p.removed ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: parts are a fixed in-order slicing of one string
            <del key={i}>{p.text}</del>
          ) : (
            // biome-ignore lint/suspicious/noArrayIndexKey: parts are a fixed in-order slicing of one string
            <span key={i}>{p.text}</span>
          ),
        )}
      </Tag>
    </div>
  );
}

function RowView({ row }: { row: Row }) {
  if (row.kind === "fold") {
    return (
      <details className="sbs-fold">
        <summary className="slug">
          {row.rows.length} unchanged passage{row.rows.length === 1 ? "" : "s"}
        </summary>
        {row.rows.map((r, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: rows are a fixed in-order list
          <RowView key={i} row={r} />
        ))}
      </details>
    );
  }
  return (
    <div className={`sbs-row${row.changed ? " sbs-changed" : ""}`}>
      <CellView cell={row.left} side="before" />
      <CellView cell={row.right} side="after" />
    </div>
  );
}

export function SideBySide({
  blocks,
  authorKind,
  fromRevision,
  toRevision,
}: {
  blocks: DiffBlock[];
  authorKind: "agent" | "human";
  fromRevision: number;
  toRevision: number;
}) {
  const rows = fold(toRows(blocks));
  return (
    <div
      className={`sbs ${authorKind === "agent" ? "changes-agent" : "changes-human"}`}
    >
      <div className="sbs-head" aria-hidden="true">
        <span className="slug">Before · Rev {fromRevision}</span>
        <span className="slug">After · Rev {toRevision}</span>
      </div>
      {rows.map((row, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows are a fixed in-order list
        <RowView key={i} row={row} />
      ))}
    </div>
  );
}
