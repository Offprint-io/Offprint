import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { permanentRedirect } from "next/navigation";
import { CopyButton } from "@/app/components/copy-button";
import { NotFoundView } from "@/app/components/not-found-view";
import { CrossMark } from "@/app/components/proof-marks";
import { TopBar } from "@/app/components/top-bar";
import { documentPath, requireSignInFor } from "@/lib/access";
import { db } from "@/lib/db/client";
import { documentMembers, users } from "@/lib/db/schema";
import { resolveByHandleAndSlug, splitSlug } from "@/lib/documents";
import { getEntitlements } from "@/lib/entitlements";
import { assertCan } from "@/lib/mcp/authz";
import { listReadReceipts } from "@/lib/reads";
import { listShareLinkInvitees, listShareLinks } from "@/lib/share-links";
import { getViewerUserId } from "@/lib/viewer";
import {
  addMemberAction,
  changeRoleAction,
  createShareLinkAction,
  inviteByEmailAction,
  removeMemberAction,
  revokeShareLinkAction,
  setAddressAction,
  setVisibilityAction,
  transferOwnershipAction,
} from "./actions";

type Params = { handle: string; slug: string };
type Search = {
  error?: string;
  invited?: string;
  invite_url?: string;
  email_sent?: string;
  email_reason?: string;
  share_link?: string;
  invited_readers?: string;
  reader_links?: string;
  saved?: string;
};

const day = new Intl.DateTimeFormat("en", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

// Why the link is being shown instead of emailed (lib/email.ts Outcome). Only
// "skipped" means nothing is set up; a quota wall or a dead key is a working
// configuration failing right now, and saying otherwise sends the owner off to
// fix something that isn't broken. Either way it's never the address's fault.
function unsentReason(reason: string | undefined): string {
  if (reason === "skipped") return "Mail delivery isn't configured.";
  if (reason === "quota" || reason === "auth") {
    return "We couldn't send the email just now.";
  }
  return "The email didn't go through.";
}

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

const ASSIGNABLE_ROLES = ["editor", "commenter", "viewer"] as const;

export default async function SharePage({
  params,
  searchParams,
}: {
  params: Promise<Params>;
  searchParams: Promise<Search>;
}) {
  const { handle, slug } = await params;
  const search = await searchParams;

  const [resolved, viewerId] = await Promise.all([
    resolveByHandleAndSlug(handle, slug),
    getViewerUserId(),
  ]);
  const here = documentPath(handle, slug, "/share");
  if (resolved.redirect) permanentRedirect(`${resolved.redirect.url}/share`);
  if (!resolved.document) {
    requireSignInFor(viewerId, here);
    return <NotFoundView />;
  }
  const doc = resolved.document;

  try {
    await assertCan(viewerId, doc.id, "manage");
  } catch {
    requireSignInFor(viewerId, here);
    return <NotFoundView />;
  }

  const ownerEnt = await getEntitlements(doc.ownerId);
  const links = ownerEnt.shareLinks
    ? await listShareLinks(viewerId as string, doc.id)
    : [];
  const invitees = await listShareLinkInvitees(
    viewerId as string,
    doc.id,
    links.filter((l) => l.restricted).map((l) => l.id),
  );
  const receipts = ownerEnt.readReceipts ? await listReadReceipts(doc.id) : [];
  const readerLinks = (search.reader_links ?? "")
    .split("\n")
    .map((line) => line.split(" "))
    .filter((parts) => parts.length === 2) as [string, string][];
  const address = splitSlug(doc.slug);
  // Going private needs the owner's plan; a document that's already private
  // after a lapse can always be made public again.
  const canGoPrivate = ownerEnt.privateDocuments;
  const lapsedPrivate = doc.visibility === "private" && !canGoPrivate;
  const members = await db
    .select({
      userId: documentMembers.userId,
      role: documentMembers.role,
      handle: users.handle,
      displayName: users.displayName,
    })
    .from(documentMembers)
    .innerJoin(users, eq(documentMembers.userId, users.id))
    .where(eq(documentMembers.documentId, doc.id));

  const docFields = (
    <>
      <input type="hidden" name="doc_handle" value={handle} />
      <input type="hidden" name="doc_slug" value={slug} />
      <input type="hidden" name="document_id" value={doc.id} />
    </>
  );

  const roleOptions = ASSIGNABLE_ROLES.map((r) => (
    <option key={r} value={r}>
      {r}
    </option>
  ));

  return (
    <main className="doc-shell flex-1">
      <div className="press-rail" aria-hidden="true" />
      <TopBar
        crumbs={[
          { label: doc.title, href: `/@${handle}/${slug}` },
          { label: "Settings" },
        ]}
      />

      <div className="mx-auto max-w-3xl px-5 py-8 lg:py-10">
        <h1 className="doc-title text-[2rem] leading-tight font-semibold tracking-tight">
          {doc.title}
        </h1>
        <p className="app-sub">
          Who can read this document, who works on it, and where it lives.
        </p>

        {search.error ? (
          <p
            className="margin-note mt-6 flex items-baseline gap-2 text-agent"
            role="alert"
          >
            <CrossMark className="h-3 w-3 shrink-0 self-center" />
            {search.error}
          </p>
        ) : null}
        {search.invited ? (
          <div className="card mt-6">
            <p className="flex flex-wrap items-baseline gap-3">
              <span className="mark mark-human">Invite issued</span>
              <span className="text-sm">{search.invited}</span>
            </p>
            {search.email_sent !== "true" && search.invite_url ? (
              <>
                <p className="margin-note mt-3">
                  {unsentReason(search.email_reason)} Hand them this link:
                </p>
                <p className="mt-2 flex items-start gap-3">
                  <span className="min-w-0 break-all font-mono text-xs text-faint">
                    {search.invite_url}
                  </span>
                  <span className="shrink-0">
                    <CopyButton
                      text={search.invite_url}
                      label="Copy invite link"
                    />
                  </span>
                </p>
              </>
            ) : (
              <p className="slug mt-2">Sent by mail.</p>
            )}
          </div>
        ) : null}

        <section className="card mt-8" aria-labelledby="visibility-h">
          <h2 id="visibility-h" className="app-section-title">
            Visibility
          </h2>
          <form
            action={setVisibilityAction}
            className="mt-4 flex flex-col gap-3"
          >
            {docFields}
            <label className="flex items-start gap-3 text-sm">
              <input
                type="radio"
                name="visibility"
                value="public"
                defaultChecked={doc.visibility === "public"}
                className="mt-1"
              />
              <span>
                <span className="font-medium">Public</span>
                <span className="block text-faint">
                  Anyone with the link can read it. It isn&rsquo;t listed or
                  indexed anywhere.
                </span>
              </span>
            </label>
            <label
              className={`flex items-start gap-3 text-sm ${canGoPrivate ? "" : "text-faint"}`}
            >
              <input
                type="radio"
                name="visibility"
                value="private"
                defaultChecked={doc.visibility === "private"}
                disabled={!canGoPrivate && !lapsedPrivate}
                className="mt-1"
              />
              <span>
                <span className="font-medium">Private</span>
                <span className="block text-faint">
                  Only the people below, and anyone holding a share link.
                  {canGoPrivate ? null : (
                    <>
                      {" "}
                      <a href="/settings/billing" className="pencil-link">
                        Private documents come with Pro
                      </a>
                    </>
                  )}
                </span>
              </span>
            </label>
            {lapsedPrivate ? (
              <p className="max-w-[60ch] text-sm text-faint">
                Your plan no longer includes private documents, so this one is
                read-only while it stays private. Making it public makes it
                editable again.
              </p>
            ) : null}
            <div className="flex items-center gap-4">
              <button type="submit" className="stamp stamp-small">
                Save visibility
              </button>
              {search.saved === "visibility" ? (
                <output className="slug">Saved</output>
              ) : null}
            </div>
          </form>
        </section>

        <section className="mt-8" aria-labelledby="members-h">
          <h2 id="members-h" className="app-section-title">
            People with access
          </h2>
          <div className="card card-flush mt-3">
            {members.map((m) => (
              <div
                key={m.userId}
                className="card-row flex-wrap justify-between"
              >
                <span className="font-medium">@{m.handle}</span>
                {m.role === "owner" ? (
                  <span className="mark mark-human">Owner</span>
                ) : (
                  <span className="flex flex-wrap items-center gap-3">
                    <form
                      action={changeRoleAction}
                      className="flex items-center gap-2"
                    >
                      {docFields}
                      <input
                        type="hidden"
                        name="member_user_id"
                        value={m.userId}
                      />
                      <select
                        name="role"
                        defaultValue={m.role}
                        aria-label={`Role for @${m.handle}`}
                        className="ruled-input py-1.5 text-sm"
                      >
                        {roleOptions}
                      </select>
                      <button type="submit" className="stamp stamp-small">
                        Save
                      </button>
                    </form>
                    <form action={transferOwnershipAction}>
                      {docFields}
                      <input
                        type="hidden"
                        name="member_user_id"
                        value={m.userId}
                      />
                      <button
                        type="submit"
                        className="stamp stamp-small"
                        title="Transfer ownership to this member"
                      >
                        Make owner
                      </button>
                    </form>
                    <form action={removeMemberAction}>
                      {docFields}
                      <input
                        type="hidden"
                        name="member_user_id"
                        value={m.userId}
                      />
                      <button
                        type="submit"
                        className="stamp stamp-small stamp-danger"
                      >
                        Remove
                      </button>
                    </form>
                  </span>
                )}
              </div>
            ))}
          </div>
        </section>

        {/* One panel, two ways in: a handle for someone already here, an
            address for someone who isn't. Two radios swap the forms with
            :has() (globals.css), so it needs no script. */}
        <section className="add-people card mt-6" aria-labelledby="add-h">
          <h2 id="add-h" className="app-section-title">
            Add people
          </h2>
          <div className="mt-3">
            <fieldset className="billing-switch billing-switch-small">
              <legend className="sr-only">Add by</legend>
              <label>
                <input
                  type="radio"
                  name="add_by"
                  value="handle"
                  defaultChecked={!search.invited}
                />
                <span>Handle</span>
              </label>
              <label>
                <input
                  type="radio"
                  name="add_by"
                  value="mail"
                  id="add-by-mail"
                  defaultChecked={Boolean(search.invited)}
                />
                <span>Email</span>
              </label>
            </fieldset>
          </div>
          <div data-add="handle">
            <form
              action={addMemberAction}
              className="mt-4 flex flex-wrap items-center gap-3"
            >
              {docFields}
              <input
                name="member_handle"
                placeholder="@handle"
                aria-label="Handle to add"
                className="ruled-input w-52"
              />
              <select
                name="role"
                defaultValue="editor"
                aria-label="Role"
                className="ruled-input text-sm"
              >
                {roleOptions}
              </select>
              <button type="submit" className="stamp stamp-agent stamp-small">
                Add
              </button>
            </form>
            <p className="mt-3 max-w-[60ch] text-sm leading-relaxed text-faint">
              Someone who already has an Offprint account gets access right
              away.
            </p>
          </div>
          <div data-add="mail">
            <form
              action={inviteByEmailAction}
              className="mt-4 flex flex-wrap items-center gap-3"
            >
              {docFields}
              <input
                name="email"
                type="email"
                placeholder="colleague@example.com"
                aria-label="Email to invite"
                className="ruled-input w-52"
              />
              <select
                name="role"
                defaultValue="commenter"
                aria-label="Role"
                className="ruled-input text-sm"
              >
                {roleOptions}
              </select>
              <button type="submit" className="stamp stamp-agent stamp-small">
                Invite
              </button>
            </form>
            <p className="mt-3 max-w-[60ch] text-sm leading-relaxed text-faint">
              Invites expire after 14 days. An address with no account yet is
              attached automatically when they sign up with it.
            </p>
          </div>
        </section>

        <section className="card mt-6" aria-labelledby="links-h">
          <h2 id="links-h" className="app-section-title">
            Share links
          </h2>
          <p className="mt-2 max-w-[60ch] text-sm leading-relaxed text-faint">
            A link anyone can open to read this document, without an account
            {doc.visibility === "private" ? ", even though it's private" : ""}.
            Add a password or an expiry, and revoke it any time. Or name the
            people it&rsquo;s for: each gets their own link by email, it opens
            only for them, and you see who has read it.
          </p>
          {search.share_link ? (
            <div className="mt-4 rounded-md border border-rule bg-shade px-4 py-3">
              {search.invited_readers ? (
                <p className="mb-2 text-sm">
                  Shared with {search.invited_readers}{" "}
                  {search.invited_readers === "1" ? "person" : "people"}
                  {readerLinks.length
                    ? "."
                    : ". Each was sent their own link by email."}
                </p>
              ) : null}
              {readerLinks.length ? (
                <>
                  <p className="margin-note">
                    {unsentReason(search.email_reason)} Hand each person their
                    own link:
                  </p>
                  <ul className="mt-2 mb-3 flex flex-col gap-2">
                    {readerLinks.map(([email, url]) => (
                      <li key={email} className="flex items-start gap-3">
                        <span className="min-w-0 text-xs">
                          <span className="font-medium">{email}</span>{" "}
                          <span className="break-all font-mono text-faint">
                            {url}
                          </span>
                        </span>
                        <span className="shrink-0">
                          <CopyButton
                            text={url}
                            label={`Copy link for ${email}`}
                          />
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
              <p className="text-sm font-medium">
                Copy this link now. It won&rsquo;t be shown again.
              </p>
              <p className="mt-2 flex items-start gap-3">
                <span className="min-w-0 break-all font-mono text-xs">
                  {search.share_link}
                </span>
                <span className="shrink-0">
                  <CopyButton
                    text={search.share_link}
                    label="Copy share link"
                  />
                </span>
              </p>
            </div>
          ) : null}
          {ownerEnt.shareLinks ? (
            <>
              {links.length ? (
                <ul className="mt-4 flex flex-col text-sm">
                  {links.map((l) => (
                    <li
                      key={l.id}
                      className="flex flex-wrap items-center justify-between gap-3 border-b border-rule py-2.5"
                    >
                      <span>
                        <span className="font-medium">
                          {l.label ?? "Untitled link"}
                        </span>
                        <span className="text-faint">
                          {l.restricted ? " · named people only" : ""}
                          {l.hasPassword ? " · password" : ""}
                          {l.expiresAt
                            ? l.expiresAt.getTime() < Date.now()
                              ? " · expired"
                              : ` · expires ${l.expiresAt.toISOString().slice(0, 10)}`
                            : " · no expiry"}
                          {` · opened ${l.uses} time${l.uses === 1 ? "" : "s"}`}
                        </span>
                        {l.restricted ? (
                          <span className="mt-1 flex flex-col gap-0.5 text-xs">
                            {invitees
                              .filter((i) => i.linkId === l.id)
                              .map((i) => (
                                <span key={i.email}>
                                  {i.email}
                                  <span className="text-faint">
                                    {i.firstOpenedAt
                                      ? ` · opened ${day.format(i.firstOpenedAt)}`
                                      : " · not opened yet"}
                                  </span>
                                </span>
                              ))}
                          </span>
                        ) : null}
                      </span>
                      <form action={revokeShareLinkAction}>
                        {docFields}
                        <input type="hidden" name="link_id" value={l.id} />
                        <button
                          type="submit"
                          className="stamp stamp-small stamp-danger"
                        >
                          Revoke
                        </button>
                      </form>
                    </li>
                  ))}
                </ul>
              ) : null}
              <form
                action={createShareLinkAction}
                className="mt-4 flex flex-wrap items-end gap-3"
              >
                {docFields}
                <label className="text-sm">
                  Label
                  <input
                    name="label"
                    placeholder="For the review board"
                    className="ruled-input mt-1 block w-48"
                  />
                </label>
                <label className="text-sm">
                  Password (optional)
                  <input
                    name="password"
                    type="password"
                    autoComplete="new-password"
                    className="ruled-input mt-1 block w-40"
                  />
                </label>
                <label className="w-full text-sm">
                  Only these people (optional)
                  <textarea
                    name="invitees"
                    rows={2}
                    placeholder="dana@example.com, sam@example.com"
                    className="ruled-input mt-1 block w-full resize-y"
                  />
                  <span className="mt-1 block text-xs text-faint">
                    Each person is emailed their own link and proves their
                    address by opening it. No account needed. Leave empty for a
                    link anyone can open.
                  </span>
                </label>
                <label className="text-sm">
                  Expires
                  <select
                    name="expiry"
                    defaultValue="never"
                    className="ruled-input mt-1 block"
                  >
                    <option value="never">Never</option>
                    <option value="1d">In 1 day</option>
                    <option value="7d">In 7 days</option>
                    <option value="30d">In 30 days</option>
                  </select>
                </label>
                <button type="submit" className="stamp stamp-agent stamp-small">
                  Create link
                </button>
              </form>
            </>
          ) : (
            <p className="mt-4 text-sm">
              <a href="/settings/billing" className="pencil-link">
                Share links come with Pro
              </a>
            </p>
          )}
        </section>

        <section id="readers" className="card mt-6" aria-labelledby="readers-h">
          <h2 id="readers-h" className="app-section-title">
            Who opened it
          </h2>
          <p className="mt-2 max-w-[60ch] text-sm leading-relaxed text-faint">
            The people you shared this with by name — members, and the people on
            a link for named people — and when they opened it. You get an email
            the first time each one does. Anyone reading through the public page
            or an open link is only counted.
          </p>
          {ownerEnt.readReceipts ? (
            receipts.length ? (
              <ul className="mt-4 flex flex-col text-sm">
                {receipts.map((r) => (
                  <li
                    key={`${r.via}-${r.name}-${r.firstOpenedAt.getTime()}`}
                    className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-b border-rule py-2.5"
                  >
                    <span>
                      <span className="font-medium">{r.name}</span>
                      <span className="text-faint">
                        {r.via === "member"
                          ? " · member"
                          : ` · ${r.linkLabel ?? "share link"}`}
                      </span>
                    </span>
                    <span className="text-faint">
                      first {day.format(r.firstOpenedAt)}
                      {r.opens > 1
                        ? ` · last ${day.format(r.lastOpenedAt)} · ${r.opens} opens`
                        : ""}
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-4 text-sm text-faint">
                No one you&rsquo;ve named has opened it yet.
              </p>
            )
          ) : (
            <p className="mt-4 text-sm">
              <a href="/settings/billing" className="pencil-link">
                Read receipts come with Pro
              </a>
            </p>
          )}
        </section>

        <section className="card mt-6" aria-labelledby="address-h">
          <h2 id="address-h" className="app-section-title">
            Address
          </h2>
          <p className="mt-2 max-w-[60ch] text-sm leading-relaxed text-faint">
            The link people open. Changing it keeps the old one redirecting, and
            the permanent short link never changes.
          </p>
          {ownerEnt.cleanUrls ? (
            <form
              action={setAddressAction}
              className="mt-4 flex flex-col gap-3"
            >
              {docFields}
              <label className="flex flex-wrap items-baseline gap-1 text-sm">
                <span className="font-mono text-faint">/@{handle}/</span>
                <input
                  name="new_slug"
                  defaultValue={address.stem}
                  aria-label="Address"
                  className="ruled-input w-56 font-mono"
                />
                {address.clean ? null : (
                  <span className="font-mono text-faint">-xxxxxx</span>
                )}
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  name="clean"
                  defaultChecked={address.clean}
                />
                Clean URL, without the random suffix
              </label>
              <p className="max-w-[60ch] text-sm text-faint">
                A clean URL can be guessed by anyone who knows your handle. Keep
                the suffix for documents only the link should open.
              </p>
              <button type="submit" className="stamp stamp-small self-start">
                Save address
              </button>
            </form>
          ) : (
            <>
              <p className="mt-4 break-all font-mono text-sm">
                /@{handle}/{doc.slug}
              </p>
              <p className="mt-3 text-sm">
                <a href="/settings/billing" className="pencil-link">
                  Change the address with Pro
                </a>
              </p>
            </>
          )}
        </section>
      </div>
    </main>
  );
}
