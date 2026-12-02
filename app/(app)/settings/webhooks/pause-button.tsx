import { PauseIcon, PlayIcon } from "@/app/components/app-icons";
import { pauseWebhookAction, resumeWebhookAction } from "./actions";
import { PendingButton } from "./pending-button";

// Pause, or Resume when paused: an icon button in a form. Nothing for an
// endpoint paused by the plan, which only the plan can resume.
export function PauseResumeButton({
  id,
  paused,
  pausedReason,
  from,
  labeled,
}: {
  id: string;
  paused: boolean;
  pausedReason: string | null;
  from?: "detail";
  // Icon with its word beside it, for the endpoint's own page.
  labeled?: boolean;
}) {
  if (paused && pausedReason === "plan") return null;
  const label = paused ? "Resume endpoint" : "Pause endpoint";
  return (
    <form action={paused ? resumeWebhookAction : pauseWebhookAction}>
      <input type="hidden" name="endpoint_id" value={id} />
      {from ? <input type="hidden" name="from" value={from} /> : null}
      <PendingButton
        className={`stamp stamp-small${labeled ? " inline-flex items-center gap-1.5" : ""}`}
        aria-label={label}
        title={label}
      >
        {paused ? (
          <PlayIcon className="h-4 w-4" />
        ) : (
          <PauseIcon className="h-4 w-4" />
        )}
        {labeled ? (paused ? "Resume" : "Pause") : null}
      </PendingButton>
    </form>
  );
}
