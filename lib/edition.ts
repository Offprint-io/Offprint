// Which edition this deployment runs.
//
// community (the default): every account gets every feature with no limits,
// and there is no billing, pricing page or product email. Code under ee/ is
// never called.
//
// cloud: the plans, Stripe billing, upgrade prompts and product emails in
// ee/ (Offprint Commercial License, see ee/LICENSE). offprint.io sets
// OFFPRINT_EDITION=cloud.
//
// This file and the few files listed in ee/README.md are the only places core
// code reaches into ee/.

export type Edition = "community" | "cloud";

export function edition(): Edition {
  return process.env.OFFPRINT_EDITION === "cloud" ? "cloud" : "community";
}

export function isCloud(): boolean {
  return edition() === "cloud";
}

// Marketing and help copy names plans (Pro, Team, prices) because offprint.io
// sells them. The community edition has no plans, so those sentences go.
// Matches whole sentences that name a plan (Pro, Team) or a price.
const PLAN_TERM =
  /\b(Pro|Team)\b|\bon a plan\b|\bneed no plan\b|\bpricing\b|\$\d+/;

export function withoutPlanTalk(text: string): string {
  if (isCloud()) return text;
  const sentences = text.match(/[^.!?]+[.!?]+\s*|[^.!?]+$/g) ?? [];
  return sentences
    .filter((s) => !PLAN_TERM.test(s))
    .join("")
    .trim();
}
