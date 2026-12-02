import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { db } from "@/lib/db/client";
import { emailSends, users } from "@/lib/db/schema";
import { eventsForSend } from "@/lib/email-events";
import { emailLabel } from "../../labels";
import { StatusMark } from "../../send-table";

export const metadata: Metadata = {
  title: "Send · Outreach · Admin · Offprint",
  robots: { index: false, follow: false },
};

const fmt = (d: Date | null) =>
  d ? `${d.toISOString().replace("T", " ").slice(0, 19)} UTC` : "—";

const EVENT: Record<string, string> = {
  "email.sent": "Accepted by the receiving side",
  "email.delivered": "Delivered",
  "email.delivery_delayed": "Delivery delayed",
  "email.opened": "Opened",
  "email.clicked": "Clicked",
  "email.bounced": "Bounced",
  "email.complained": "Marked as spam",
  "email.failed": "Failed",
};

export default async function SendDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const send = await db.query.emailSends.findFirst({
    where: eq(emailSends.id, id),
  });
  if (!send) notFound();
  const [person, events] = await Promise.all([
    send.userId
      ? db.query.users.findFirst({ where: eq(users.id, send.userId) })
      : null,
    eventsForSend(send.id),
  ]);

  const facts: Array<[string, string]> = [
    ["To", send.toEmail],
    ["Email", emailLabel(send.kind)],
    ["Subject", send.subject || "—"],
    ["Source", send.source],
    ["Attempted", fmt(send.createdAt)],
    ["Accepted by Resend", fmt(send.sentAt)],
    ["Delivered", fmt(send.deliveredAt)],
    ["First opened", fmt(send.firstOpenedAt)],
    ["Opens", String(send.opens)],
    ["First clicked", fmt(send.firstClickedAt)],
    ["Clicks", String(send.clicks)],
    ["Bounced", fmt(send.bouncedAt)],
    ["Marked spam", fmt(send.complainedAt)],
    ["Resend id", send.messageId ?? "—"],
  ];
  if (send.failure) facts.push(["Failure", send.failure]);
  if (send.httpStatus) facts.push(["HTTP status", String(send.httpStatus)]);
  if (send.error) facts.push(["Error", send.error]);

  return (
    <>
      <a href="/admin/outreach/log" className="pencil-link text-sm">
        ← Send log
      </a>
      <section className="mt-4 grid gap-4 lg:grid-cols-[1fr_24rem]">
        <div className="card">
          <h2 className="app-section-title flex items-center gap-3">
            {person ? (
              <a href={`/admin/users/${person.id}`} className="pencil-link">
                @{person.handle}
              </a>
            ) : (
              "Deleted account"
            )}
            <StatusMark status={send.status} />
          </h2>
          <dl className="mt-4 grid grid-cols-[10rem_1fr] gap-x-4 gap-y-2 text-sm">
            {facts.map(([k, v]) => (
              <div key={k} className="contents">
                <dt className="text-faint">{k}</dt>
                <dd className="break-words">{v}</dd>
              </div>
            ))}
          </dl>
          {person ? (
            <a
              href={`/admin/outreach/log?user=${person.id}`}
              className="pencil-link mt-4 inline-block text-sm"
            >
              All emails to @{person.handle}
            </a>
          ) : null}
        </div>
        <div className="card card-flush">
          <div className="card-head">
            <h2 className="app-section-title">Events from Resend</h2>
          </div>
          {events.length ? (
            events.map((e) => (
              <div
                key={e.id}
                className="card-row flex-col items-start gap-0 text-left"
              >
                <span className="text-sm font-medium">
                  {EVENT[e.type] ?? e.type}
                </span>
                <span className="text-xs text-faint">{fmt(e.occurredAt)}</span>
                {e.detail ? (
                  <span className="text-xs break-all text-faint">
                    {JSON.stringify(e.detail)}
                  </span>
                ) : null}
              </div>
            ))
          ) : (
            <p className="p-5 text-sm text-faint">None yet.</p>
          )}
        </div>
      </section>
    </>
  );
}
