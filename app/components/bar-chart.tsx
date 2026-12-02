// A small server-rendered bar chart: one column per day, optionally stacked
// by series. Plain divs and CSS — no chart library, no client JavaScript —
// with a text summary for screen readers and a native tooltip per day.

export type ChartSeries = { key: string; label: string; color: string };

export function BarChart({
  title,
  days,
  counts,
  series,
}: {
  title: string;
  days: string[];
  counts: Record<string, number[]>;
  series: ChartSeries[];
}) {
  const totals = days.map((_, i) =>
    series.reduce((sum, s) => sum + (counts[s.key]?.[i] ?? 0), 0),
  );
  const max = Math.max(1, ...totals);
  const sum = totals.reduce((a, b) => a + b, 0);

  return (
    <figure className="card">
      <figcaption className="flex items-baseline justify-between gap-3">
        <span className="app-section-title">{title}</span>
        <span className="text-sm text-faint">
          {sum.toLocaleString()} in {days.length} days
        </span>
      </figcaption>
      <div
        role="img"
        aria-label={`${title}: ${sum} over the last ${days.length} days`}
        className="mt-4 flex h-32 items-end gap-[3px]"
      >
        {days.map((day, i) => {
          const total = totals[i];
          return (
            <div
              key={day}
              className="flex h-full min-w-0 flex-1 flex-col justify-end"
              title={`${day}: ${series
                .map((s) => `${s.label} ${counts[s.key]?.[i] ?? 0}`)
                .join(", ")}`}
            >
              {total === 0 ? (
                <div className="h-px bg-rule" />
              ) : (
                series.map((s) => {
                  const v = counts[s.key]?.[i] ?? 0;
                  return v === 0 ? null : (
                    <div
                      key={s.key}
                      style={{
                        height: `${(v / max) * 100}%`,
                        background: s.color,
                      }}
                    />
                  );
                })
              )}
            </div>
          );
        })}
      </div>
      <div className="mt-2 flex justify-between text-xs text-faint">
        <span>{days[0]?.slice(5)}</span>
        {series.length > 1 ? (
          <span className="flex items-center gap-3">
            {series.map((s) => (
              <span key={s.key} className="flex items-center gap-1.5">
                <span
                  className="inline-block h-2 w-2"
                  style={{ background: s.color }}
                />
                {s.label}
              </span>
            ))}
          </span>
        ) : null}
        <span>{days[days.length - 1]?.slice(5)}</span>
      </div>
    </figure>
  );
}
