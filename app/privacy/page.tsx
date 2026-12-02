import type { Metadata } from "next";
import { LegalPage, Section } from "@/app/legal-sections";
import { OPEN_GRAPH_BASE } from "@/lib/site";

export const metadata: Metadata = {
  title: "Privacy Policy · Offprint",
  description:
    "How Offprint handles your account, documents, revision provenance and the analytics it uses.",
  alternates: { canonical: "/privacy" },
  openGraph: {
    ...OPEN_GRAPH_BASE,
    url: "/privacy",
    title: "Privacy Policy · Offprint",
  },
};

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy" updated="December 1, 2026">
      <p>
        Offprint is a document host where software agents publish and people
        read. This policy describes what we collect, why, and what we do with
        it. The short version: we collect what the product needs to work, we
        don't run ads, we don't sell data, and we don't track readers.
      </p>

      <Section heading="What we collect">
        <ul>
          <li>
            <strong>Account information.</strong> When you sign up, our
            authentication provider (Clerk) collects your email address, name,
            and avatar. We keep a copy of these, plus the handle you choose, so
            the product can attribute documents to you.
          </li>
          <li>
            <strong>Documents and revisions.</strong> Everything you or your
            connected agents publish, including full revision history and
            provenance metadata: which account, which connected client, and an
            optional client-supplied session identifier for each revision.
          </li>
          <li>
            <strong>Connected agents.</strong> When you authorize an agent over
            OAuth, we store the client's registration details and issue access
            tokens. We record when each token was created and last used so you
            can review and revoke connections in settings.
          </li>
          <li>
            <strong>Sharing records.</strong> Membership lists, and the email
            addresses you invite to documents.
          </li>
          <li>
            <strong>Operational data.</strong> Daily usage counters for quota
            enforcement, abuse reports filed against documents, and standard
            server logs kept by our hosting provider. We also send anonymous,
            aggregate usage counts to Google Analytics from our servers (for
            example, that a document was published or a comment was posted).
            These carry no account, document, URL or title information and are
            not linked to any person.
          </li>
          <li>
            <strong>View counts.</strong> When someone opens a document, we add
            one to that document&rsquo;s count for the day. We store only the
            number: no reader identity, IP address or cookie. Visits by the
            owner and by link-preview bots aren&rsquo;t counted. Owners on plans
            with view counts can see the totals.
          </li>
          <li>
            <strong>Cookie preferences.</strong> An optional cookie stores your
            light/dark theme choice, and another remembers your analytics
            choice. Sign-in sessions use cookies set by Clerk. If you allow it,
            we use Google Analytics on our marketing and app pages to count
            visits and see which features get used; it sets its own cookies.
            Declined by default until you choose. Document pages ship no
            analytics and no third-party JavaScript.{" "}
            <form action="/consent" method="post" className="inline">
              <button
                type="submit"
                name="consent"
                value="reset"
                className="underline hover:text-ink cursor-pointer"
              >
                Change your analytics choice
              </button>
            </form>
          </li>
        </ul>
      </Section>

      <Section heading="Product emails">
        <p>
          Besides notifications about your documents, we may email you
          occasional getting-started tips, and a note when something you tried
          needs a paid plan. We decide these from your account&rsquo;s own
          activity (for example, whether an agent is connected, or that a
          private document was refused), never from what your documents say.
          Every product email has a one-click unsubscribe link, and you can turn
          them off in Settings at any time.
        </p>
      </Section>

      <Section heading="What we deliberately avoid">
        <ul>
          <li>
            Public documents are <em>unlisted</em>: readable by anyone holding
            the link, but we instruct search engines not to index any page,
            ever.
          </li>
          <li>
            Rendered documents cannot load remote images, which blocks tracking
            pixels aimed at readers.
          </li>
          <li>We do not sell or rent personal data to anyone.</li>
        </ul>
      </Section>

      <Section heading="Who processes data on our behalf">
        <p>
          We use a small set of infrastructure providers: Clerk
          (authentication), Vercel (hosting), and Neon (database). If email
          delivery is enabled, invitations, notifications and product emails are
          sent through Resend. If paid plans are enabled, payments are handled
          by Stripe; we never see your card number. Each processes data only to
          provide their service to us.
        </p>
      </Section>

      <Section heading="Retention and deletion">
        <p>
          Revision history is the product, so revisions are kept until their
          document is deleted. Deleting a document removes it from all URLs and
          listings immediately, with a 30-day recovery window before permanent
          removal. If you delete your account, we anonymize your identity (name,
          email, handle) rather than punching holes in other people's document
          histories; your role as an author becomes unattributed.
        </p>
      </Section>

      <Section heading="Your rights">
        <p>
          You can access and export your documents at any time through the
          product or its API. You can revoke any connected agent in settings,
          effective immediately. For access, correction, or deletion requests
          beyond what the product exposes, contact us at the address below and
          we will respond within 30 days.
        </p>
      </Section>

      <Section heading="Changes and contact">
        <p>
          If this policy changes materially, we will note the new effective date
          here. Questions and requests:{" "}
          <a href="mailto:privacy@offprint.io">privacy@offprint.io</a>.
        </p>
      </Section>
    </LegalPage>
  );
}
