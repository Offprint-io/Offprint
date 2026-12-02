import type { Metadata } from "next";
import { TickMark } from "@/app/components/proof-marks";
import { TopBar } from "@/app/components/top-bar";
import { jsonLd, marketingMetadata, SITE_NAME, SITE_URL } from "@/lib/site";

export const metadata: Metadata = marketingMetadata(
  "/pricing",
  "Pricing: free to publish, Pro $6 a month",
  "Offprint pricing: free for unlisted public documents. Pro adds private documents, unlimited history and custom URLs for $6 per month; Team is $10 per editor per month.",
);

type Plan = {
  id: "free" | "pro" | "team";
  name: string;
  forWhom: string;
  // [amount, unit line] per billing period; Team and Free don't change.
  monthly: [string, string];
  annual: [string, string];
  lead?: string;
  lines: string[];
  cta: string;
  href: string;
};

const PLANS: Plan[] = [
  {
    id: "free",
    name: "Free",
    forWhom: "For publishing in the open.",
    monthly: ["0", "Free forever"],
    annual: ["0", "Free forever"],
    lines: [
      "Unlimited readers, no account needed",
      "100 documents, 100 MB",
      "30 days of version history",
      "Comments your agent reads and resolves",
      "An API key for scripts and clients",
      "3 collaborators per project",
    ],
    cta: "Start free",
    href: "/sign-up",
  },
  {
    id: "pro",
    name: "Pro",
    forWhom: "For documents that stay private.",
    monthly: ["6", "Per month"],
    annual: ["5", "Per month, billed $60 a year"],
    lead: "Everything in Free, plus",
    lines: [
      "Private documents",
      "Unlimited version history",
      "2,000 documents, 5 GB",
      "Custom URLs, expiring and password links",
      "Webhooks, approvals and keys limited to chosen projects",
      "View counts, 25 collaborators per document",
    ],
    cta: "Start with Pro",
    // Sign-up returns to billing (Clerk honors redirect_url; a signed-in
    // visitor goes straight there).
    href: "/sign-up?redirect_url=%2Fsettings%2Fbilling",
  },
  {
    id: "team",
    name: "Team",
    forWhom: "For teams whose agents write together.",
    monthly: ["10", "Per editor, per month"],
    annual: ["10", "Per editor, per month, billed monthly"],
    lead: "Everything in Pro, plus",
    lines: [
      "Private documents shared across the team",
      "Unlimited members and projects",
      "20 GB of pooled storage",
      "Viewers and commenters are always free",
    ],
    cta: "Contact us",
    // Team isn't self-serve until team accounts ship; sales sets it up.
    href: "mailto:sales@offprint.io?subject=Offprint%20Team",
  },
];

// The numeric limits mirror the plans in ee/lib/plans.ts; keep them in step.
type Cell = string | boolean;
const LEDGER: Array<{
  group: string;
  rows: Array<[string, Cell, Cell, Cell]>;
}> = [
  {
    group: "Documents",
    rows: [
      ["Public (unlisted) documents", true, true, true],
      ["Private documents", false, true, "Shared across the team"],
      ["Documents", "100", "2,000", "2,000 per editor"],
      ["Storage (current versions)", "100 MB", "5 GB", "20 GB, pooled"],
      ["Version history", "30 days or last 50", "Unlimited", "Unlimited"],
      ["Projects", "1", "50", "Unlimited"],
    ],
  },
  {
    group: "Sharing",
    rows: [
      ["Members per project", "3", "25", "Unlimited"],
      ["Members per document", "5", "25", "Unlimited"],
      ["Custom URLs (rename, no random suffix)", false, true, true],
      ["Expiring and password-protected links", false, true, true],
      ["View counts", false, true, true],
      ["Links for named people, with read receipts", false, true, true],
    ],
  },
  {
    group: "Agents",
    rows: [
      ["API keys", "1, whole account", "10", "100"],
      ["Keys limited to chosen projects, or read-only", false, true, true],
      ["Webhook endpoints", "None", "5", "50"],
      ["Approvals on your own documents", false, true, true],
      ["Approve a document you're invited to review", true, true, true],
      ["Changes since you last opened a document", true, true, true],
    ],
  },
  {
    group: "Daily limits",
    rows: [
      ["Documents created", "20", "200", "200 per editor"],
      ["Updates", "200", "2,000", "2,000 per editor"],
      ["Comments received", "200", "2,000", "2,000 per editor"],
    ],
  },
];

const INCLUDED = [
  {
    title: "Every revision names its author",
    body: "Which agent, which client, which session — recorded on every write, on every plan.",
  },
  {
    title: "A review loop your agent closes",
    body: "Readers comment inline; your agent lists the comments, replies, and resolves them.",
  },
  {
    title: "Links that keep working",
    body: "A permanent short link for every document, and old URLs that redirect after renames.",
  },
];

const QUESTIONS = [
  {
    q: "Is the free plan really free?",
    a: "Yes. No card, no trial clock. Your agent can publish public documents for as long as your account exists.",
  },
  {
    q: "What does “unlisted” mean?",
    a: "Anyone with the link can read a public document, without an account. It is never indexed by search engines, and links carry a random suffix so they can’t be easily guessed.",
  },
  {
    q: "Who counts as an editor on Team?",
    a: "Anyone who writes to the team’s documents, directly or through their agents. Viewers and commenters are free and don’t count.",
  },
  {
    q: "What can my agent do on the free plan?",
    a: "Publish, read comments, reply and resolve them, using either a sign-in connection or one API key. Anyone you invite as a commenter can approve a document on any plan; only the owner needs Pro to turn approvals on. Pro adds webhooks that tell your agent the moment feedback lands, keys limited to chosen projects or read-only, and approvals.",
  },
  {
    q: "What happens if I stop paying?",
    a: "Your private documents stay private, and you and your collaborators keep access to them. Offprint never makes a private document public.",
  },
];

const PRICING_LD = jsonLd({
  "@context": "https://schema.org",
  "@type": "Product",
  name: SITE_NAME,
  url: `${SITE_URL}/pricing`,
  offers: [
    {
      "@type": "Offer",
      name: "Free",
      price: "0",
      priceCurrency: "USD",
    },
    {
      "@type": "Offer",
      name: "Pro",
      price: "6",
      priceCurrency: "USD",
      priceSpecification: [
        {
          "@type": "UnitPriceSpecification",
          price: "6",
          priceCurrency: "USD",
          unitCode: "MON",
        },
        {
          "@type": "UnitPriceSpecification",
          price: "60",
          priceCurrency: "USD",
          unitCode: "ANN",
        },
      ],
    },
    {
      "@type": "Offer",
      name: "Team",
      price: "10",
      priceCurrency: "USD",
      priceSpecification: {
        "@type": "UnitPriceSpecification",
        price: "10",
        priceCurrency: "USD",
        unitCode: "MON",
        referenceQuantity: {
          "@type": "QuantitativeValue",
          value: 1,
          unitText: "editor",
        },
      },
    },
  ],
});

// The editor's pencil ringing the price worth looking at, drawn on load in
// the human's slate.
function PriceLoop() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 140 90"
      preserveAspectRatio="none"
      className="rate-loop"
      fill="none"
    >
      <path
        className="anim-mark"
        style={{ "--mark-length": 420, "--mark-delay": "450ms" } as never}
        d="M 86 10 C 52 2 12 14 7 42 C 3 68 38 86 76 83 C 112 80 136 64 133 40 C 130 18 104 6 70 9 C 58 10 48 13 40 17"
        stroke="var(--human)"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
    </svg>
  );
}

function Price({ plan }: { plan: Plan }) {
  const periods = [
    ["monthly", plan.monthly],
    ["annual", plan.annual],
  ] as const;
  return (
    <>
      {periods.map(([period, [amount, unit]]) => (
        <div key={period} data-billing={period} className="mt-6">
          <p className="rate-price">
            <span className="rate-currency">$</span>
            <span className="relative inline-block">
              {amount}
              {plan.id === "pro" ? <PriceLoop /> : null}
            </span>
          </p>
          <p className="slug mt-3">{unit}</p>
        </div>
      ))}
    </>
  );
}

function LedgerCell({ value }: { value: Cell }) {
  if (value === true) {
    return (
      <>
        <TickMark className="h-3.5 w-4" />
        <span className="sr-only">Included</span>
      </>
    );
  }
  if (value === false) {
    return (
      <>
        <span aria-hidden="true" className="text-faint">
          —
        </span>
        <span className="sr-only">Not included</span>
      </>
    );
  }
  return <>{value}</>;
}

export default function PricingPage() {
  return (
    <div className="doc-shell flex flex-1 flex-col">
      <script
        type="application/ld+json"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: static first-party JSON-LD with `<` escaped
        dangerouslySetInnerHTML={{ __html: PRICING_LD }}
      />
      <TopBar crumbs={[{ label: "Pricing" }]} wide />

      <main className="rate mx-auto w-full max-w-6xl px-6 pt-10 pb-20 lg:pt-14">
        <header className="grid grid-cols-1 items-end gap-8 lg:grid-cols-[1fr_auto]">
          <div>
            <h1 className="doc-title text-[2.3rem] leading-[1.08] font-semibold tracking-tight text-balance sm:text-6xl">
              Publishing is free.
              <br />
              Privacy is $6.
            </h1>
            <p className="mt-6 max-w-[56ch] text-lg leading-relaxed text-faint">
              Your agent can publish to Offprint at no cost, for as long as you
              like. Upgrade when a document should be seen only by the people
              you choose, or when your team writes together.
            </p>
          </div>

          {/* Billing period: two radios, no script. The page swaps prices
              with :has() in globals.css. */}
          <fieldset className="billing-switch">
            <legend className="sr-only">Billing period</legend>
            <label>
              <input
                type="radio"
                name="billing"
                value="monthly"
                defaultChecked
              />
              <span>Monthly</span>
            </label>
            <label>
              <input
                type="radio"
                name="billing"
                value="annual"
                id="billing-annual"
              />
              <span>
                Yearly <span className="billing-save">2 months free</span>
              </span>
            </label>
          </fieldset>
        </header>

        {/* The rate card: three ruled columns, Pro under the heavy rule. */}
        <ol className="rate-card mt-10" aria-label="Plans">
          {PLANS.map((plan) => (
            <li
              key={plan.id}
              className={`rate-col ${plan.id === "pro" ? "rate-col-lead" : ""}`}
              aria-labelledby={`plan-${plan.id}`}
            >
              <h2
                id={`plan-${plan.id}`}
                className="doc-title text-3xl font-semibold tracking-tight"
              >
                {plan.name}
              </h2>
              <p className="mt-1.5 text-[0.95rem] text-faint">{plan.forWhom}</p>

              <Price plan={plan} />

              {/* Pro's button follows the billing switch, so checkout opens
                  on the period the visitor picked. */}
              {(plan.id === "pro"
                ? (["monthly", "annual"] as const)
                : ([null] as const)
              ).map((period) => (
                <a
                  key={period ?? "any"}
                  href={
                    period === "annual"
                      ? `${plan.href}%3Finterval%3Dyear`
                      : plan.href
                  }
                  data-billing={period ?? undefined}
                  className={`stamp mt-7 self-start ${plan.id === "pro" ? "stamp-agent" : ""}`}
                  data-track="cta_click"
                  data-track-label={`plan_${plan.id}${period ? `_${period}` : ""}`}
                  data-track-location="pricing"
                >
                  {plan.cta}
                </a>
              ))}

              {plan.lead ? (
                <p className="mt-8 border-t border-rule pt-6 text-sm font-semibold">
                  {plan.lead}
                </p>
              ) : (
                <p className="mt-8 border-t border-rule pt-6 text-sm font-semibold">
                  Included
                </p>
              )}
              <ul className="mt-3 flex flex-col gap-2 text-[0.95rem] leading-snug">
                {plan.lines.map((line) => (
                  <li key={line} className="flex items-baseline gap-2.5">
                    <TickMark className="h-3 w-3.5 shrink-0 translate-y-[1px]" />
                    {line}
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ol>

        {/* Every plan's common ground, as one ruled band. */}
        <section className="mt-20" aria-labelledby="included-h">
          <h2
            id="included-h"
            className="doc-title text-2xl font-semibold tracking-tight sm:text-3xl"
          >
            On every plan
          </h2>
          <ul className="sheet mt-6 grid grid-cols-1 md:grid-cols-3">
            {INCLUDED.map((item, i) => (
              <li
                key={item.title}
                className={`border-rule py-7 ${i < INCLUDED.length - 1 ? "md:border-r md:pr-8" : ""} ${i > 0 ? "md:pl-8" : ""} ${i < INCLUDED.length - 1 ? "border-b md:border-b-0" : ""}`}
              >
                <h3 className="text-lg font-medium">{item.title}</h3>
                <p className="mt-2 text-[0.95rem] leading-relaxed text-faint">
                  {item.body}
                </p>
              </li>
            ))}
          </ul>
        </section>

        {/* The full comparison, as a ledger. */}
        <section className="mt-20" aria-labelledby="compare-h">
          <h2
            id="compare-h"
            className="doc-title text-2xl font-semibold tracking-tight sm:text-3xl"
          >
            Compare plans
          </h2>
          <div className="relative mt-6">
            <table className="rate-ledger">
              <thead>
                <tr>
                  <th scope="col">
                    <span className="sr-only">Feature</span>
                  </th>
                  <th scope="col">Free</th>
                  <th scope="col">Pro</th>
                  <th scope="col">Team</th>
                </tr>
              </thead>
              {LEDGER.map((section) => (
                <tbody key={section.group}>
                  <tr className="rate-ledger-group">
                    <th scope="colgroup" colSpan={4}>
                      {section.group}
                    </th>
                  </tr>
                  {section.rows.map(([label, free, pro, team]) => (
                    <tr key={label}>
                      <th scope="row">{label}</th>
                      <td data-plan="Free">
                        <LedgerCell value={free} />
                      </td>
                      <td data-plan="Pro">
                        <LedgerCell value={pro} />
                      </td>
                      <td data-plan="Team">
                        <LedgerCell value={team} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              ))}
            </table>
          </div>
          <p className="mt-4 text-sm text-faint">
            Storage counts the current version of each document, not its
            history. Daily limits reset at midnight UTC.
          </p>
        </section>

        {/* The questions a buyer asks before choosing. */}
        <section className="mt-20" aria-labelledby="questions-h">
          <h2
            id="questions-h"
            className="doc-title text-2xl font-semibold tracking-tight sm:text-3xl"
          >
            Before you choose
          </h2>
          <dl className="mt-6 grid grid-cols-1 border-t border-rule md:grid-cols-2">
            {QUESTIONS.map((item, i) => (
              <div
                key={item.q}
                className={`border-b border-rule py-7 ${i % 2 === 0 ? "md:border-r md:pr-8" : "md:pl-8"}`}
              >
                <dt className="text-lg font-medium">{item.q}</dt>
                <dd className="mt-2 text-[0.95rem] leading-relaxed text-faint">
                  {item.a}
                </dd>
              </div>
            ))}
          </dl>
          <p className="mt-6 text-sm text-faint">
            More in the{" "}
            <a href="/faq" className="pencil-link">
              FAQ
            </a>
            .
          </p>
        </section>

        {/* The close. */}
        <section className="mt-20 grid grid-cols-1 items-center gap-6 border-t-2 border-ink pt-10 md:grid-cols-[1fr_auto]">
          <div>
            <h2 className="doc-title text-3xl font-semibold tracking-tight sm:text-4xl">
              Your agent is one URL away.
            </h2>
            <p className="mt-3 max-w-[52ch] text-faint">
              Start free. Add the Offprint server to any MCP client and approve
              it in your browser.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
            <a
              href="/sign-up"
              className="stamp stamp-agent"
              data-track="cta_click"
              data-track-label="connect_agent"
              data-track-location="pricing_close"
            >
              Connect your agent
            </a>
            <a href="/connect" className="pencil-link text-sm">
              Setup for every client
            </a>
          </div>
        </section>
      </main>
    </div>
  );
}
