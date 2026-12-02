import type { Metadata } from "next";
import { cookies, headers } from "next/headers";
import { after } from "next/server";
import { NotFoundView } from "@/app/components/not-found-view";
import { CrossMark } from "@/app/components/proof-marks";
import { TopBar } from "@/app/components/top-bar";
import { getDocumentContent } from "@/lib/documents";
import { renderDocument } from "@/lib/markdown/render";
import { stripLeadingDuplicateTitle } from "@/lib/markdown/strip-title";
import { recordRead } from "@/lib/reads";
import {
  isUnlocked,
  readerCookieName,
  readerFromCookie,
  recordShareLinkUse,
  resolveShareLink,
  unlockCookieName,
} from "@/lib/share-links";
import { isLikelyBot, recordView } from "@/lib/views";

// A share link's reading view: the document, read-only, for whoever holds the
// link — no account needed, private documents included. Script-free and
// noindex like every reading surface (proxy.ts), and the token never leaves
// via a Referer.
export const metadata: Metadata = {
  title: "Shared document · Offprint",
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function ShareLinkPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ wrong?: string; sent?: string; expired?: string }>;
}) {
  const { token } = await params;
  const { wrong, sent, expired } = await searchParams;
  const resolved = await resolveShareLink(token);
  if (!resolved) return <NotFoundView />;
  const { link, document } = resolved;

  const cookieStore = await cookies();
  // A link for named people opens only for a proven invitee; the gate mails
  // a fresh link to anyone who gives an address on the list.
  const invitee = link.restricted
    ? await readerFromCookie(
        link,
        cookieStore.get(readerCookieName(link.id))?.value,
      )
    : null;
  if (link.restricted && !invitee) {
    return (
      <main className="doc-shell flex-1">
        <TopBar crumbs={[{ label: "Shared document" }]} />
        <div className="mx-auto max-w-md px-6 py-16">
          <h1 className="doc-title text-3xl font-medium tracking-tight">
            This document is shared with specific people
          </h1>
          {sent ? (
            <p className="mt-3 leading-relaxed text-faint">
              If that address is one it was shared with, a link to open it is on
              its way. It works for one hour.
            </p>
          ) : (
            <p className="mt-3 leading-relaxed text-faint">
              {expired
                ? "That link has expired or isn\u2019t valid any more. "
                : ""}
              Enter the email address it was shared with, and we&rsquo;ll send
              you a link to open it.
            </p>
          )}
          <form
            method="post"
            action={`/s/${encodeURIComponent(token)}/request`}
            className="mt-8 flex flex-col gap-4"
          >
            <input
              type="email"
              name="email"
              required
              autoComplete="email"
              aria-label="Email address"
              className="ruled-input w-full"
            />
            <button type="submit" className="stamp stamp-agent self-start">
              {sent ? "Send another link" : "Send me a link"}
            </button>
          </form>
        </div>
      </main>
    );
  }
  if (!isUnlocked(link, cookieStore.get(unlockCookieName(link.id))?.value)) {
    return (
      <main className="doc-shell flex-1">
        <TopBar crumbs={[{ label: "Shared document" }]} />
        <div className="mx-auto max-w-md px-6 py-16">
          <h1 className="doc-title text-3xl font-medium tracking-tight">
            This document is protected
          </h1>
          <p className="mt-3 leading-relaxed text-faint">
            Enter the password you were given with the link.
          </p>
          <form
            method="post"
            action={`/s/${encodeURIComponent(token)}/unlock`}
            className="mt-8 flex flex-col gap-4"
          >
            <input
              type="password"
              name="password"
              required
              autoComplete="off"
              aria-label="Password"
              className="ruled-input w-full"
            />
            {wrong ? (
              <p
                className="margin-note flex items-baseline gap-2 text-agent"
                role="alert"
              >
                <CrossMark className="h-3 w-3 shrink-0 self-center" />
                That password isn&rsquo;t right.
              </p>
            ) : null}
            <button type="submit" className="stamp stamp-agent self-start">
              Open document
            </button>
          </form>
        </div>
      </main>
    );
  }

  // The link is the authorization: read the head revision directly.
  const data = await getDocumentContent(null, document.id, undefined, {
    document,
    role: null,
  });
  const rendered = await renderDocument(
    document.id,
    data.revision.revision,
    data.content,
  );
  const { html } = stripLeadingDuplicateTitle(rendered.html, document.title);

  const userAgent = (await headers()).get("user-agent");
  if (!isLikelyBot(userAgent)) {
    after(async () => {
      try {
        await Promise.all([
          recordShareLinkUse(link.id),
          recordView(document.id),
          invitee ? recordRead(document.id, { inviteeId: invitee.id }) : null,
        ]);
      } catch (err) {
        console.error(`share link use ${link.id} failed`, err);
      }
    });
  }

  return (
    <main className="doc-shell flex-1">
      <TopBar crumbs={[{ label: document.title }]} />
      <div className="mx-auto max-w-3xl px-6 py-12">
        <article className="min-w-0">
          <h1 className="doc-title text-4xl leading-tight font-medium tracking-tight text-balance">
            {document.title}
          </h1>
          <p className="slug mt-4">
            {invitee
              ? `Shared with ${invitee.email} · the owner sees when you open it · `
              : "Shared with you · "}
            Rev {data.revision.revision}
            {link.expiresAt
              ? ` · link expires ${link.expiresAt.toISOString().slice(0, 10)}`
              : ""}
          </p>
          <div
            className="prose-doc mt-10"
            // biome-ignore lint/security/noDangerouslySetInnerHtml: sanitized by rehype-sanitize with a strict allowlist (SPEC §8)
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </article>
      </div>
    </main>
  );
}
