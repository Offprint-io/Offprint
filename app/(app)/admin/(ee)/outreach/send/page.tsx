import type { Metadata } from "next";
import { relativeTime } from "@/app/components/format";
import {
  isLifecycleKind,
  LIFECYCLE_KINDS,
  type LifecycleKind,
  MANUAL_MAX_RECIPIENTS,
  planManualSend,
} from "@/ee/lib/lifecycle";
import {
  isSegment,
  lifecycleConfig,
  previewFor,
  SEGMENTS,
  type Segment,
  searchRecipients,
} from "@/ee/lib/lifecycle-admin";
import { sendManualOutreachAction } from "../../actions";
import { emailLabel } from "../labels";
import { SelectAll } from "./select-all";

// Sending up to 50 emails, paced under Resend's rate limit, takes ~30 s.
export const maxDuration = 120;

export const metadata: Metadata = {
  title: "Send an email · Outreach · Admin · Offprint",
  robots: { index: false, follow: false },
};

type Params = {
  kind?: string;
  segment?: string;
  q?: string;
  step?: string;
  u?: string | string[];
  extra?: string;
  include_paid?: string;
  allow_repeat?: string;
  result?: string;
};

const list = (v: string | string[] | undefined) =>
  v === undefined ? [] : Array.isArray(v) ? v : [v];

// Handles, emails or ids pasted into the box: commas, spaces or new lines.
const splitRefs = (s: string | undefined) =>
  (s ?? "").split(/[\s,;]+/).filter(Boolean);

type Result = {
  kind: string;
  sent: string[];
  failed: Array<[string, string]>;
  skipped: Array<[string, string]>;
  unknown: string[];
  stopped: string | null;
};

function decodeResult(raw: string | undefined): Result | null {
  if (!raw) return null;
  try {
    return JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));
  } catch {
    return null;
  }
}

const STOPPED: Record<string, string> = {
  quota: "Stopped early: Resend's rate limit or quota was reached.",
  auth: "Stopped early: Resend refused the key or the sender domain.",
  skipped: "Stopped early: RESEND_API_KEY isn't set.",
};

export default async function SendOutreachPage({
  searchParams,
}: {
  searchParams: Promise<Params>;
}) {
  const p = await searchParams;
  const kind: LifecycleKind =
    p.kind && isLifecycleKind(p.kind) ? p.kind : "share_privately";
  const segment: Segment =
    p.segment && isSegment(p.segment) ? p.segment : "free";
  const q = p.q ?? "";
  const includePaid = p.include_paid === "1";
  const allowRepeat = p.allow_repeat === "1";
  const picked = list(p.u);
  const extra = p.extra ?? "";
  const refs = [...picked, ...splitRefs(extra)];
  const result = decodeResult(p.result);
  const config = lifecycleConfig();

  if (result) return <ResultView result={result} />;

  if (p.step === "review") {
    const plan = await planManualSend(kind, refs, {
      includePaid,
      allowRepeat,
    });
    const preview = previewFor(kind);
    const back = new URLSearchParams({
      kind,
      segment,
      q,
      extra,
      ...(includePaid ? { include_paid: "1" } : {}),
      ...(allowRepeat ? { allow_repeat: "1" } : {}),
    });
    for (const id of picked) back.append("u", id);
    return (
      <>
        <a
          href={`/admin/outreach/send?${back}`}
          className="pencil-link text-sm"
        >
          ← Change recipients
        </a>
        <section className="mt-4 grid gap-4 lg:grid-cols-[1fr_22rem]">
          <div className="card">
            <h2 className="app-section-title">
              Send “{emailLabel(kind)}” to {plan.send.length}{" "}
              {plan.send.length === 1 ? "person" : "people"}?
            </h2>
            <p className="mt-2 text-sm text-faint">
              Subject: {preview.subject} ·{" "}
              <a
                href={`/admin/outreach/emails/${kind}`}
                target="_blank"
                rel="noreferrer"
                className="pencil-link"
              >
                Preview
              </a>
            </p>
            {plan.send.length ? (
              <ul className="mt-4 flex flex-col gap-1 text-sm">
                {plan.send.map((r) => (
                  <li key={r.id}>
                    <span className="font-medium">@{r.handle}</span>{" "}
                    <span className="text-faint">{r.email}</span>
                    {r.repeat ? (
                      <span className="mark mark-agent ml-2">Repeat</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 text-sm">Nobody here can receive it.</p>
            )}
            {plan.send.length ? (
              <form action={sendManualOutreachAction} className="mt-6">
                <input type="hidden" name="kind" value={kind} />
                {plan.send.map((r) => (
                  <input key={r.id} type="hidden" name="u" value={r.id} />
                ))}
                {includePaid ? (
                  <input type="hidden" name="include_paid" value="1" />
                ) : null}
                {allowRepeat ? (
                  <input type="hidden" name="allow_repeat" value="1" />
                ) : null}
                <label className="flex items-start gap-2 text-sm">
                  <input
                    type="checkbox"
                    name="confirm"
                    value="1"
                    required
                    className="mt-1 size-4"
                  />
                  <span>
                    Send now from {config.from}. This emails real people and
                    can't be undone.
                  </span>
                </label>
                <button type="submit" className="stamp mt-4">
                  Send {plan.send.length}{" "}
                  {plan.send.length === 1 ? "email" : "emails"}
                </button>
              </form>
            ) : null}
          </div>
          <div className="flex flex-col gap-4">
            <SkipList skipped={plan.skip.map((s) => [s.handle, s.reason])} />
            {plan.unknown.length ? (
              <div className="card">
                <h2 className="app-section-title">Not found</h2>
                <p className="mt-2 text-sm text-faint">
                  {plan.unknown.join(", ")}
                </p>
              </div>
            ) : null}
          </div>
        </section>
      </>
    );
  }

  const rows = await searchRecipients({ q, segment });
  const pickedSet = new Set(picked);

  return (
    <>
      <a href="/admin/outreach" className="pencil-link text-sm">
        ← Outreach
      </a>
      <form
        id="send-form"
        action="/admin/outreach/send"
        method="get"
        className="mt-4 flex flex-col gap-4"
      >
        <div className="card grid gap-4 md:grid-cols-[1fr_1fr_1fr_auto] md:items-end">
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs font-semibold text-faint">Email</span>
            <select name="kind" defaultValue={kind} className="ruled-input">
              {LIFECYCLE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {emailLabel(k)}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs font-semibold text-faint">Show</span>
            <select
              name="segment"
              defaultValue={segment}
              className="ruled-input"
            >
              {Object.entries(SEGMENTS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="text-xs font-semibold text-faint">Search</span>
            <input
              name="q"
              defaultValue={q}
              placeholder="Handle, email or name"
              className="ruled-input"
            />
          </label>
          <button type="submit" className="stamp stamp-small">
            Filter
          </button>
        </div>

        <div className="card card-flush relative overflow-x-auto">
          <div className="card-head flex flex-wrap items-center justify-between gap-2">
            <h2 className="app-section-title">
              {rows.length === 200 ? "First 200" : rows.length}{" "}
              {rows.length === 1 ? "account" : "accounts"}
            </h2>
            <span className="text-xs text-faint">
              Up to {MANUAL_MAX_RECIPIENTS} per send. Unsubscribed and
              unverified accounts can't be selected.
            </span>
          </div>
          <table className="ledger ledger-tight w-full min-w-[52rem] border-collapse">
            <thead>
              <tr>
                <th scope="col" className="w-8">
                  <SelectAll form="send-form" />
                </th>
                <th scope="col">Person</th>
                <th scope="col">Plan</th>
                <th scope="col">Joined</th>
                <th scope="col">Docs</th>
                <th scope="col">Agent</th>
                <th scope="col">Product emails received</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const blocked = r.optedOut
                  ? "Unsubscribed"
                  : !r.verified
                    ? "Unverified"
                    : null;
                const has = r.received.includes(kind);
                return (
                  <tr key={r.id}>
                    <td>
                      <input
                        type="checkbox"
                        name="u"
                        value={r.id}
                        disabled={Boolean(blocked)}
                        defaultChecked={pickedSet.has(r.id) && !blocked}
                        aria-label={`Select @${r.handle}`}
                        className="size-4"
                      />
                    </td>
                    <td>
                      <span className="block font-medium">
                        @{r.handle}
                        {blocked ? (
                          <span className="mark mark-agent ml-2">
                            {blocked}
                          </span>
                        ) : null}
                        {has ? (
                          <span className="mark mark-human ml-2">
                            Has this email
                          </span>
                        ) : null}
                      </span>
                      <span className="block text-xs text-faint">
                        {r.email}
                      </span>
                    </td>
                    <td className="text-sm">{r.plan}</td>
                    <td className="num text-sm text-faint">
                      {relativeTime(r.createdAt)}
                    </td>
                    <td className="num">{r.docs}</td>
                    <td className="text-sm">{r.agent ? "Yes" : "—"}</td>
                    <td className="text-xs text-faint">
                      {r.received.length
                        ? `${r.received.map(emailLabel).join(", ")} · last ${relativeTime(r.lastEmailedAt)}`
                        : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {rows.length === 0 ? (
            <p className="p-8 text-center text-sm text-faint">
              No accounts match.
            </p>
          ) : null}
        </div>

        <div className="card grid gap-4 md:grid-cols-[1fr_auto] md:items-end">
          <div className="flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-sm">
              <span className="text-xs font-semibold text-faint">
                Or paste handles or email addresses
              </span>
              <textarea
                name="extra"
                defaultValue={extra}
                rows={2}
                placeholder="@alice, bob@example.com"
                className="ruled-input"
              />
            </label>
            <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  name="include_paid"
                  value="1"
                  defaultChecked={includePaid}
                  className="size-4"
                />
                Include paid and comped accounts
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  name="allow_repeat"
                  value="1"
                  defaultChecked={allowRepeat}
                  className="size-4"
                />
                Send again to people who already got this email
              </label>
            </div>
          </div>
          <button type="submit" name="step" value="review" className="stamp">
            Review selection
          </button>
        </div>
      </form>
    </>
  );
}

function SkipList({ skipped }: { skipped: Array<[string, string]> }) {
  if (!skipped.length) return null;
  return (
    <div className="card card-flush">
      <div className="card-head">
        <h2 className="app-section-title">Skipped ({skipped.length})</h2>
      </div>
      {skipped.map(([handle, reason]) => (
        <div key={handle} className="card-row justify-between gap-3">
          <span className="truncate">@{handle}</span>
          <span className="text-sm text-faint">{reason}</span>
        </div>
      ))}
    </div>
  );
}

function ResultView({ result }: { result: Result }) {
  return (
    <>
      <a href="/admin/outreach" className="pencil-link text-sm">
        ← Outreach
      </a>
      <section className="mt-4 grid gap-4 lg:grid-cols-[1fr_22rem]">
        <div className="card">
          <h2 className="app-section-title">
            Sent “{emailLabel(result.kind)}” to {result.sent.length}{" "}
            {result.sent.length === 1 ? "person" : "people"}
          </h2>
          {result.stopped ? (
            <p className="mt-2 text-sm text-agent">
              {STOPPED[result.stopped] ?? "Stopped early."}
            </p>
          ) : null}
          {result.sent.length ? (
            <p className="mt-4 text-sm">
              {result.sent.map((h) => `@${h}`).join(", ")}
            </p>
          ) : null}
          {result.failed.length ? (
            <>
              <h3 className="mt-6 text-sm font-semibold">Not sent</h3>
              <ul className="mt-2 text-sm">
                {result.failed.map(([h, why]) => (
                  <li key={h}>
                    @{h} <span className="text-faint">({why})</span>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
          <a
            href={`/admin/outreach/send?kind=${result.kind}`}
            className="stamp stamp-small mt-6"
          >
            Send another
          </a>
        </div>
        <SkipList skipped={result.skipped} />
      </section>
    </>
  );
}
