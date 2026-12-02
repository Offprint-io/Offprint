import { ALL_FEATURES, type Features, type Limits } from "@/lib/limits";

export {
  FEATURE_KEYS,
  isOverrideKey,
  LIMIT_KEYS,
  type OverrideKey,
} from "@/lib/limits";

// The plan catalogue. Public plans are the ones /pricing sells; internal
// plans are assigned by an admin (plan_grants) and never shown for sale.
// Every limit check reads an account's Entitlements (lib/entitlements.ts),
// which start from one of these and apply per-account overrides.
//
// A null limit means unlimited. The numbers here are what /pricing states —
// keep app/(ee)/pricing/page.tsx in step.

export const PLAN_IDS = [
  "free",
  "pro",
  "team",
  "comp",
  "legacy",
  "partner",
] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export function isPlanId(value: string): value is PlanId {
  return (PLAN_IDS as readonly string[]).includes(value);
}

export type Plan = {
  id: PlanId;
  name: string;
  // Sold on /pricing and through Stripe checkout.
  public: boolean;
  limits: Limits;
  features: Features;
};

const FREE_LIMITS: Limits = {
  create: 20,
  update: 200,
  comment: 200,
  maxLiveDocuments: 100,
  maxTotalBytes: 100_000_000,
  maxProjects: 1,
  maxDirectoriesPerProject: 200,
  maxProjectMembers: 3,
  maxDocumentMembers: 5,
  historyRevisions: 50,
  historyDays: 30,
  maxPersonalTokens: 1,
  maxWebhooks: 0,
  auditDays: 7,
};

const PRO_LIMITS: Limits = {
  create: 200,
  update: 2_000,
  comment: 2_000,
  maxLiveDocuments: 2_000,
  maxTotalBytes: 5_000_000_000,
  maxProjects: 50,
  maxDirectoriesPerProject: 200,
  maxProjectMembers: 25,
  maxDocumentMembers: 25,
  historyRevisions: null,
  historyDays: null,
  maxPersonalTokens: 10,
  maxWebhooks: 5,
  auditDays: 90,
};

const NO_FEATURES: Features = {
  privateDocuments: false,
  cleanUrls: false,
  shareLinks: false,
  viewCounts: false,
  readReceipts: false,
  approvals: false,
  webhooks: false,
  scopedConnections: false,
  auditExport: false,
};

// Pro sells everything except audit export, which is Team governance.
const PRO_FEATURES: Features = { ...ALL_FEATURES, auditExport: false };

export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: "free",
    name: "Free",
    public: true,
    limits: FREE_LIMITS,
    features: NO_FEATURES,
  },
  pro: {
    id: "pro",
    name: "Pro",
    public: true,
    limits: PRO_LIMITS,
    features: PRO_FEATURES,
  },
  // Team accounts are a follow-up; until they ship, a Team grant behaves as
  // Pro for one owner, with unlimited members and projects.
  team: {
    id: "team",
    name: "Team",
    public: true,
    limits: {
      ...PRO_LIMITS,
      maxProjects: null,
      maxProjectMembers: null,
      maxDocumentMembers: null,
      maxTotalBytes: 20_000_000_000,
      maxPersonalTokens: 100,
      maxWebhooks: 50,
      auditDays: 365,
    },
    features: ALL_FEATURES,
  },
  // Friends, press, the site account: Pro, never billed.
  comp: {
    id: "comp",
    name: "Comp",
    public: false,
    limits: PRO_LIMITS,
    features: PRO_FEATURES,
  },
  // Grandfathered early accounts: what everyone had before billing — Pro
  // limits with the original 50-member caps, and every feature (new ones
  // included, audit export too).
  legacy: {
    id: "legacy",
    name: "Legacy",
    public: false,
    limits: { ...PRO_LIMITS, maxProjectMembers: 50, maxDocumentMembers: 50 },
    features: ALL_FEATURES,
  },
  partner: {
    id: "partner",
    name: "Partner",
    public: false,
    limits: {
      ...PRO_LIMITS,
      maxProjects: null,
      maxProjectMembers: null,
      maxDocumentMembers: null,
    },
    features: PRO_FEATURES,
  },
};
