"use client";

import { useActionState } from "react";
import { CopyButton } from "@/app/components/copy-button";
import { CrossMark } from "@/app/components/proof-marks";
import { type CreateState, createWebhookAction } from "./actions";
import { EndpointFields } from "./endpoint-fields";

export function CreateWebhookForm({
  projects,
}: {
  projects: { id: string; name: string }[];
}) {
  const [state, formAction, pending] = useActionState<CreateState, FormData>(
    createWebhookAction,
    { error: null, created: null },
  );

  return (
    <div className="flex flex-col gap-5">
      {state.created ? (
        <div className="rounded-md border border-rule bg-shade px-4 py-3.5">
          <p className="text-sm font-semibold">
            Endpoint added. Copy its signing secret now — it won't be shown
            again.
          </p>
          <p className="mt-1 break-all text-sm text-faint">
            {state.created.url}
          </p>
          <div className="mt-3 flex items-center justify-between gap-4">
            <code className="break-all font-mono text-[0.9rem]">
              {state.created.secret}
            </code>
            <span className="shrink-0">
              <CopyButton text={state.created.secret} label="Copy secret" />
            </span>
          </div>
        </div>
      ) : null}

      <form action={formAction} className="flex flex-col gap-5">
        <EndpointFields
          projects={projects}
          urlKey={state.url ?? ""}
          url={state.url ?? ""}
        />

        {state.error ? (
          <p className="margin-note flex items-baseline gap-2" role="alert">
            <CrossMark className="h-3 w-3 shrink-0 self-center text-agent" />
            {state.error}
          </p>
        ) : null}

        <button
          type="submit"
          disabled={pending}
          className="stamp stamp-agent self-start"
        >
          {pending ? "Adding…" : "Add endpoint"}
        </button>
      </form>
    </div>
  );
}
