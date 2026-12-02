import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { isLifecycleKind, LIFECYCLE_KINDS } from "@/ee/lib/lifecycle";
import { previewFor } from "@/ee/lib/lifecycle-admin";
import {
  fmtRate,
  outreachMetrics,
  parseFilter,
  rate,
} from "@/ee/lib/outreach-metrics";
import { renderEmail } from "@/lib/email-layout";
import { sendOutreachTestAction } from "../../../actions";
import { emailLabel } from "../../labels";

export const metadata: Metadata = {
  title: "Email preview · Outreach · Admin · Offprint",
  robots: { index: false, follow: false },
};

const TRIGGERS: Record<string, string> = {
  founder_checkin:
    'Once per account, with 2+ live documents and 3+ days since signup; any plan; no holdout; from "Jon from Offprint"',
  welcome: "Once per account, 16 hours to 7 days after signing up; any plan",
  connect_agent:
    "Signed up a day ago or more, no agent connected, no documents",
  first_publish: "Agent connected a day ago or more, no documents yet",
  share_privately: "Shares documents with others, owns no private ones",
};

const TEST_RESULT: Record<string, string> = {
  sent: "Test email sent to your address.",
  skipped: "Not sent: RESEND_API_KEY isn't set in this environment.",
  auth: "Not sent: Resend refused the key or the sender domain.",
  quota: "Not sent: Resend rate limit or quota reached.",
  error: "Not sent: Resend returned an error. Check the function logs.",
};

export default async function EmailPreviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ kind: string }>;
  searchParams: Promise<{ test?: string }>;
}) {
  const { kind } = await params;
  const { test } = await searchParams;
  if (!isLifecycleKind(kind)) notFound();
  const preview = previewFor(kind);
  const { html, text } = renderEmail({
    ...preview.content,
    unsubscribeUrl: "https://offprint.io/api/unsubscribe",
  });
  const m = await outreachMetrics(parseFilter({ period: "all", kind }));
  const i = LIFECYCLE_KINDS.indexOf(kind);
  const prev = LIFECYCLE_KINDS[i - 1];
  const next = LIFECYCLE_KINDS[i + 1];
  const trigger =
    TRIGGERS[kind] ??
    `Hit the ${kind.slice(5).replaceAll("_", " ")} limit in the last 7 days`;
  const n = (v: number) => v.toLocaleString();

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
        <a href="/admin/outreach" className="pencil-link">
          ← Outreach
        </a>
        <span className="flex gap-4">
          {prev ? (
            <a href={`/admin/outreach/emails/${prev}`} className="pencil-link">
              ← {emailLabel(prev)}
            </a>
          ) : null}
          {next ? (
            <a href={`/admin/outreach/emails/${next}`} className="pencil-link">
              {emailLabel(next)} →
            </a>
          ) : null}
        </span>
      </div>

      <section className="mt-4 grid gap-4 lg:grid-cols-[1fr_22rem]">
        <div className="card card-flush overflow-hidden">
          <div className="card-head">
            <h2 className="app-section-title">{emailLabel(kind)}</h2>
          </div>
          <dl className="grid grid-cols-[5rem_1fr] gap-x-3 gap-y-1 px-5 pt-4 text-sm">
            <dt className="text-faint">Subject</dt>
            <dd>{preview.subject}</dd>
            <dt className="text-faint">When</dt>
            <dd>{trigger}</dd>
          </dl>
          <iframe
            title={`Preview of ${emailLabel(kind)}`}
            srcDoc={html}
            sandbox=""
            className="mt-4 h-[48rem] w-full border-0 bg-white"
          />
          <details className="border-t border-rule px-5 py-3 text-sm">
            <summary className="cursor-pointer text-faint">
              Plain-text version
            </summary>
            <pre className="mt-3 whitespace-pre-wrap font-mono text-xs">
              {text}
            </pre>
          </details>
        </div>

        <div className="flex flex-col gap-4">
          <div className="card">
            <h2 className="app-section-title">Send a test</h2>
            <p className="mt-2 text-sm leading-relaxed text-faint">
              Sends this email to your own address through the live sender, with
              a [Test] subject. It shows in the send log as a test and never
              counts as a send to a user.
            </p>
            {test ? (
              <output
                className={`mt-3 block text-sm ${test === "sent" ? "text-human" : "text-agent"}`}
              >
                {TEST_RESULT[test] ?? "Unknown result."}
              </output>
            ) : null}
            <form action={sendOutreachTestAction} className="mt-4">
              <input type="hidden" name="kind" value={kind} />
              <button type="submit" className="stamp stamp-small">
                Send test to me
              </button>
            </form>
          </div>
          <div className="card">
            <h2 className="app-section-title">Send to users</h2>
            <p className="mt-2 text-sm text-faint">
              Pick recipients, review, then send.
            </p>
            <a
              href={`/admin/outreach/send?kind=${kind}`}
              className="stamp stamp-small mt-4"
            >
              Choose recipients
            </a>
          </div>
          <div className="card">
            <h2 className="app-section-title">All time</h2>
            <dl className="mt-3 grid grid-cols-2 gap-y-2 text-sm">
              <dt className="text-faint">Sent</dt>
              <dd className="num text-right">{n(m.accepted)}</dd>
              <dt className="text-faint">Delivered</dt>
              <dd className="num text-right">
                {fmtRate(rate(m.delivered, m.accepted))}
              </dd>
              <dt className="text-faint">Opened</dt>
              <dd className="num text-right">
                {fmtRate(rate(m.opened, m.delivered))}
              </dd>
              <dt className="text-faint">Clicked</dt>
              <dd className="num text-right">
                {fmtRate(rate(m.clicked, m.delivered))}
              </dd>
              <dt className="text-faint">Bounced · spam</dt>
              <dd className="num text-right">
                {n(m.bounced)} · {n(m.complained)}
              </dd>
              <dt className="text-faint">Upgraded after</dt>
              <dd className="num text-right">{n(m.converted)}</dd>
            </dl>
            <a
              href={`/admin/outreach/metrics?period=all&kind=${kind}`}
              className="pencil-link mt-3 inline-block text-sm"
            >
              Metrics and people
            </a>
          </div>
        </div>
      </section>
    </>
  );
}
