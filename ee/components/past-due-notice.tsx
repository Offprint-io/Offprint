import { pastDueFor } from "@/ee/lib/billing";
import { GRACE_DAYS } from "@/ee/lib/billing-status";

// Cloud edition: the banner over every signed-in page while a payment is
// past due. Null when there's nothing to say.
export async function pastDueNotice(userId: string) {
  const pastDue = await pastDueFor(userId);
  if (!pastDue) return null;
  return (
    <p className="billing-banner" role="alert">
      Your last payment didn't go through. Update your card within {GRACE_DAYS}{" "}
      days to keep your plan.{" "}
      <a href="/settings/billing" className="pencil-link">
        Update payment
      </a>
    </p>
  );
}
