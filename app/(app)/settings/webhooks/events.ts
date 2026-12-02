// The events an endpoint can subscribe to, in the words the settings pages use.
export const WEBHOOK_EVENT_LABELS: { type: string; label: string }[] = [
  { type: "comment.created", label: "New comment" },
  { type: "comment.replied", label: "Reply" },
  { type: "comment.resolved", label: "Thread resolved" },
  { type: "document.review_requested", label: "Review requested" },
  { type: "document.approved", label: "Approved" },
];

export function eventLabel(type: string): string {
  return WEBHOOK_EVENT_LABELS.find((e) => e.type === type)?.label ?? type;
}
