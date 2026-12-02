import { sql } from "drizzle-orm";
import { trackServer } from "@/lib/analytics";
import { db } from "@/lib/db/client";
import { LIMIT_KINDS, type LimitKind } from "@/lib/paywall";

// Cloud edition. A paid wall an account ran into: the strongest sign it would pay. Recorded
// against the account whose plan would lift it (the document owner), so the
// lifecycle job can follow up once with the feature they actually reached for.
export const UPGRADE_SIGNAL_KINDS = LIMIT_KINDS;
export type UpgradeSignalKind = LimitKind;

// Agents retry; one row per account and kind per hour is plenty.
const DEDUPE = sql`interval '1 hour'`;

export async function recordUpgradeSignal(
  userId: string,
  kind: UpgradeSignalKind,
): Promise<void> {
  try {
    await db.execute(sql`
      insert into upgrade_signals (user_id, kind)
      select ${userId}, ${kind}
      where not exists (
        select 1 from upgrade_signals
        where user_id = ${userId} and kind = ${kind}
          and created_at > now() - ${DEDUPE}
      )`);
  } catch (err) {
    // Telemetry never changes the outcome of the refused action.
    console.warn("[upgrade-signal] not recorded:", err);
  }
  trackServer("upgrade_wall", { kind });
}
