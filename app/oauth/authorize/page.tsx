import { auth } from "@clerk/nextjs/server";
import { and, eq, isNull } from "drizzle-orm";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { TickMark } from "@/app/components/proof-marks";
import { RestrictionFields } from "@/app/components/restriction-fields";
import { db } from "@/lib/db/client";
import { oauthTokens } from "@/lib/db/schema";
import { getEntitlements } from "@/lib/entitlements";
import {
  type AuthorizeParams,
  errorRedirectUrl,
  validateAuthorizeRequest,
} from "@/lib/oauth/authorize-request";
import { issuer } from "@/lib/oauth/http";
import { loadScopeTree } from "@/lib/personal-tokens";
import { ensureLocalUser } from "@/lib/viewer";
import { approveAuthorization, denyAuthorization } from "./actions";

export const metadata: Metadata = {
  title: "Authorize access · Offprint",
  robots: { index: false, follow: false },
};

const SCOPE_DESCRIPTIONS: Record<string, string> = {
  "docs:read": "Read your documents",
  "docs:write": "Create and edit your documents",
};

// The consent screen is the actual security boundary under open client
// registration (SPEC §5.4). Client name AND redirect host, verified domain
// for CIMD, plain-language scopes, the granting account, first-time marker.
export default async function AuthorizePage({
  searchParams,
}: {
  searchParams: Promise<AuthorizeParams & { notice?: string }>;
}) {
  const { notice, ...params } = await searchParams;

  const { userId: clerkUserId } = await auth();
  if (!clerkUserId) {
    const here = new URL("/oauth/authorize", issuer());
    for (const [k, v] of Object.entries(params)) {
      if (typeof v === "string") here.searchParams.set(k, v);
    }
    redirect(`/sign-in?redirect_url=${encodeURIComponent(here.toString())}`);
  }
  const user = await ensureLocalUser();
  if (!user) redirect("/sign-in");

  const v = await validateAuthorizeRequest(params);
  if (!v.ok) {
    if (v.fatal) {
      return (
        <main className="mx-auto max-w-md flex-1 px-6 py-20">
          <p className="mark mark-agent">Rejected</p>
          <h1 className="mt-5 text-2xl font-medium tracking-tight">
            Authorization request refused
          </h1>
          <p className="mt-4 leading-relaxed text-faint">{v.message}</p>
        </main>
      );
    }
    redirect(errorRedirectUrl(v));
  }

  const redirectHost = new URL(v.redirectUri).host || v.redirectUri;
  const isCimd = v.client.registrationType === "cimd";
  const verifiedDomain = isCimd ? new URL(v.client.clientId).hostname : null;

  const priorGrant = await db.query.oauthTokens.findFirst({
    where: and(
      eq(oauthTokens.userId, user.id),
      eq(oauthTokens.clientId, v.client.id),
      isNull(oauthTokens.revokedAt),
    ),
  });

  const ent = await getEntitlements(user.id);
  const scopeTree = ent.scopedConnections ? await loadScopeTree(user.id) : [];

  const hidden = (
    <>
      {Object.entries(params).map(([k, val]) =>
        typeof val === "string" ? (
          <input key={k} type="hidden" name={k} value={val} />
        ) : null,
      )}
    </>
  );

  return (
    <main className="mx-auto max-w-md flex-1 px-6 py-16">
      <p className="slug">
        <strong>Offprint</strong> · Sign-off requested
      </p>

      <h1 className="mt-8 text-3xl font-medium tracking-tight text-balance">
        {v.client.clientName} asks to write under your name
      </h1>

      <div className="mt-8 border-y border-rule py-5">
        {verifiedDomain ? (
          <p className="flex items-baseline gap-3">
            <span className="mark mark-human">Verified</span>
            <span className="font-mono text-sm">{verifiedDomain}</span>
          </p>
        ) : (
          <p className="flex items-baseline gap-3">
            <span className="mark mark-agent">Unverified</span>
            <span className="text-sm text-faint">
              self-registered client — identity not established
            </span>
          </p>
        )}
        <p className="slug mt-4">
          You will be sent to{" "}
          <span className="normal-case tracking-normal text-ink">
            {redirectHost}
          </span>
        </p>
        {!priorGrant ? (
          <p className="margin-note mt-4">
            first time connecting this client — make sure you recognize both the
            name and the address above
          </p>
        ) : (
          <p className="slug mt-4">connected before · on file</p>
        )}
      </div>

      {notice ? (
        <p role="alert" className="mark mark-agent mt-6 block normal-case">
          {notice}
        </p>
      ) : null}

      <p className="slug mt-8">This grants it leave to:</p>
      <ul className="mt-3 flex flex-col gap-2">
        {v.scopes.map((s) => (
          <li key={s} className="flex items-baseline gap-3 text-[0.95rem]">
            <TickMark className="h-3.5 w-3.5 shrink-0 self-center text-agent" />
            {SCOPE_DESCRIPTIONS[s] ?? s}
          </li>
        ))}
      </ul>

      <p className="slug mt-8 normal-case tracking-normal">
        Signing as <span className="text-ink">@{user.handle}</span> (
        {user.email})
      </p>

      <form id="approve-form" action={approveAuthorization} className="mt-8">
        {hidden}
        <p className="slug">Limit this connection</p>
        <div className="mt-3">
          <RestrictionFields
            projects={scopeTree}
            allowed={ent.scopedConnections}
          />
        </div>
      </form>

      <div className="mt-10 flex items-center gap-5">
        <button type="submit" form="approve-form" className="stamp stamp-agent">
          Authorize
        </button>
        <form action={denyAuthorization}>
          {hidden}
          <button type="submit" className="stamp stamp-flat">
            Deny
          </button>
        </form>
      </div>
      <p className="slug mt-6">
        revocable any time in settings · nothing is granted until you stamp it
      </p>
    </main>
  );
}
