import { relativeTime } from "@/app/components/format";
import type { sendHistory } from "@/lib/email-events";
import { emailLabel } from "./labels";

type Row = Awaited<ReturnType<typeof sendHistory>>[number];

const STATUS: Record<string, { text: string; tone: "good" | "bad" | "plain" }> =
  {
    pending: { text: "Sending", tone: "plain" },
    failed: { text: "Failed", tone: "bad" },
    sent: { text: "Sent", tone: "plain" },
    delivery_delayed: { text: "Delayed", tone: "plain" },
    delivered: { text: "Delivered", tone: "plain" },
    opened: { text: "Opened", tone: "good" },
    clicked: { text: "Clicked", tone: "good" },
    bounced: { text: "Bounced", tone: "bad" },
    complained: { text: "Marked spam", tone: "bad" },
  };

export function StatusMark({ status }: { status: string }) {
  const s = STATUS[status] ?? { text: status, tone: "plain" as const };
  const cls =
    s.tone === "good"
      ? "mark mark-human"
      : s.tone === "bad"
        ? "mark mark-agent"
        : "text-sm";
  return <span className={cls}>{s.text}</span>;
}

const SOURCE: Record<string, string> = {
  auto: "Daily job",
  manual: "Manual",
  test: "Test",
};

export function SendTable({
  rows,
  showPerson = true,
}: {
  rows: Row[];
  showPerson?: boolean;
}) {
  return (
    <table className="ledger ledger-tight w-full min-w-[48rem] border-collapse">
      <thead>
        <tr>
          <th scope="col">When</th>
          {showPerson ? <th scope="col">Person</th> : null}
          <th scope="col">Email</th>
          <th scope="col">Status</th>
          <th scope="col">Opens · clicks</th>
          <th scope="col">
            <span className="sr-only">Details</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id}>
            <td className="num text-sm text-faint">
              {relativeTime(new Date(r.created_at))}
            </td>
            {showPerson ? (
              <td>
                {r.user_id ? (
                  <a
                    href={`/admin/users/${r.user_id}`}
                    className="pencil-link block"
                  >
                    @{r.handle}
                  </a>
                ) : (
                  <span className="block">{r.handle}</span>
                )}
                <span className="block text-xs text-faint">{r.to_email}</span>
              </td>
            ) : null}
            <td className="text-sm">
              <span className="block">{emailLabel(r.kind)}</span>
              <span className="block text-xs text-faint">
                {SOURCE[r.source] ?? r.source}
                {r.sent_by_handle && r.source !== "auto"
                  ? ` by @${r.sent_by_handle}`
                  : ""}
              </span>
            </td>
            <td>
              <StatusMark status={r.status} />
              {r.failure ? (
                <span className="block text-xs text-faint">
                  {r.failure}
                  {r.error ? `: ${r.error}` : ""}
                </span>
              ) : null}
            </td>
            <td className="num text-sm">
              {r.opens || r.clicks ? `${r.opens} · ${r.clicks}` : "—"}
            </td>
            <td>
              <a
                href={`/admin/outreach/log/${r.id}`}
                className="pencil-link text-sm"
              >
                Details
              </a>
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
