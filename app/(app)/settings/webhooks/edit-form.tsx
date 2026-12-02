"use client";

import { useActionState } from "react";
import { CrossMark } from "@/app/components/proof-marks";
import { type EditState, updateWebhookAction } from "./actions";
import { EndpointFields } from "./endpoint-fields";

export function EditWebhookForm({
  endpointId,
  url,
  events,
  chosenProjects,
  projects,
}: {
  endpointId: string;
  url: string;
  events: string[];
  chosenProjects: string[];
  projects: { id: string; name: string }[];
}) {
  const [state, formAction, pending] = useActionState<EditState, FormData>(
    updateWebhookAction,
    { error: null, saved: false },
  );

  return (
    <form action={formAction} className="flex flex-col gap-5">
      <input type="hidden" name="endpoint_id" value={endpointId} />
      <EndpointFields
        projects={projects}
        url={url}
        urlKey={url}
        events={events}
        chosenProjects={chosenProjects}
      />

      {state.error ? (
        <p className="margin-note flex items-baseline gap-2" role="alert">
          <CrossMark className="h-3 w-3 shrink-0 self-center text-agent" />
          {state.error}
        </p>
      ) : null}
      {state.saved ? (
        <output className="text-sm text-human">Saved.</output>
      ) : null}

      <button
        type="submit"
        disabled={pending}
        className="stamp stamp-agent self-start"
      >
        {pending ? "Saving…" : "Save changes"}
      </button>
    </form>
  );
}
