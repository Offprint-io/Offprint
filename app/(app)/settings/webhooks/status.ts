import { AUTO_PAUSE_AFTER, type EndpointListing } from "@/lib/webhooks";

// The one-line state of an endpoint, shared by the list and its deliveries page.
export function endpointStatus(e: EndpointListing): {
  label: string;
  tone: string;
} {
  if (e.pausedReason === "plan") {
    return { label: "Paused · over plan limit", tone: "text-faint" };
  }
  if (e.pausedReason === "failures") {
    return {
      label: `Paused · ${AUTO_PAUSE_AFTER} failures in a row`,
      tone: "text-danger",
    };
  }
  if (e.pausedReason === "owner")
    return { label: "Paused", tone: "text-faint" };
  if (e.lastDeliveryOk === null) {
    return { label: "No deliveries yet", tone: "text-faint" };
  }
  return e.lastDeliveryOk
    ? { label: "Last delivery succeeded", tone: "text-human" }
    : {
        label: `Failing · ${e.consecutiveFailures} in a row`,
        tone: "text-danger",
      };
}
