// What an account may do, as numbers (limits) and switches (features).
// Every limit check in the app reads an account's Entitlements
// (lib/entitlements.ts), never a plan catalogue directly. The community
// edition grants everything (UNLIMITED below); the cloud edition (ee/) maps
// each account to a plan.
//
// A null limit means unlimited.

export type Limits = {
  // Daily buckets (lib/quota.ts), per owner.
  create: number | null;
  update: number | null;
  comment: number | null;
  maxLiveDocuments: number | null;
  // Bytes across each live document's current version.
  maxTotalBytes: number | null;
  maxProjects: number | null;
  maxDirectoriesPerProject: number | null;
  // Collaborators, never counting the owner.
  maxProjectMembers: number | null;
  maxDocumentMembers: number | null;
  // Version history visible to readers; older revisions are soft-deleted.
  // A revision is kept while it is within the newest N OR younger than D
  // days. Null keeps everything.
  historyRevisions: number | null;
  historyDays: number | null;
  // Agent infrastructure (catalogued ahead of the features they gate).
  // Personal access tokens an account may hold at once.
  maxPersonalTokens: number | null;
  // Webhook endpoints an account may register; 0 = none.
  maxWebhooks: number | null;
  // How far back the audit log reaches.
  auditDays: number | null;
};

export type Features = {
  privateDocuments: boolean;
  cleanUrls: boolean;
  shareLinks: boolean;
  viewCounts: boolean;
  // Who among the people a document is shared with opened it, and an email
  // to the owner on each one's first open.
  readReceipts: boolean;
  // Opt-in review state on your own documents (draft, in review, approved).
  // Reviewers never need it: any commenter can approve when invited.
  approvals: boolean;
  // Signed POSTs to your endpoints on comment and review events.
  webhooks: boolean;
  // Restricting a token or OAuth connection to a project or directory.
  scopedConnections: boolean;
  // Downloading the audit log.
  auditExport: boolean;
};

// Fixed across plans: a single document is at most 1 MB.
export const MAX_DOCUMENT_BYTES = 1_000_000;

export const UNLIMITED: Limits = {
  create: null,
  update: null,
  comment: null,
  maxLiveDocuments: null,
  maxTotalBytes: null,
  maxProjects: null,
  maxDirectoriesPerProject: null,
  maxProjectMembers: null,
  maxDocumentMembers: null,
  historyRevisions: null,
  historyDays: null,
  maxPersonalTokens: null,
  maxWebhooks: null,
  auditDays: null,
};

export const ALL_FEATURES: Features = {
  privateDocuments: true,
  cleanUrls: true,
  shareLinks: true,
  viewCounts: true,
  readReceipts: true,
  approvals: true,
  webhooks: true,
  scopedConnections: true,
  auditExport: true,
};

// Keys an override may replace, and whether each is a limit or a feature.
export const LIMIT_KEYS = Object.keys(UNLIMITED) as (keyof Limits)[];
export const FEATURE_KEYS = Object.keys(ALL_FEATURES) as (keyof Features)[];
export type OverrideKey = keyof Limits | keyof Features;

export function isOverrideKey(value: string): value is OverrideKey {
  return (
    (LIMIT_KEYS as string[]).includes(value) ||
    (FEATURE_KEYS as string[]).includes(value)
  );
}
