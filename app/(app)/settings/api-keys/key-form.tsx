"use client";

import { useActionState, useEffect } from "react";
import { CopyButton } from "@/app/components/copy-button";
import { CrossMark } from "@/app/components/proof-marks";
import { createApiKeyAction, type KeyFormState } from "./actions";

const CREATE_ID = "slip-add-key";
const CREATED_ID = "slip-key-created";

function SlipHeader({ title, target }: { title: string; target: string }) {
  return (
    <div className="flex items-center justify-between gap-4 border-b border-rule pb-3">
      <p className="slug">
        <strong>{title}</strong>
      </p>
      <button
        type="button"
        className="text-faint hover:text-ink"
        popoverTarget={target}
        popoverTargetAction="hide"
        aria-label="Close"
      >
        <CrossMark className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

// The create slip and, once a key exists, a second slip that shows the
// secret on its own. They are siblings, so hiding the create slip doesn't
// hide the result. `fields` is the server-rendered scope picker, passed
// through so this client component stays small. Always rendered (even at the
// plan's key limit) so the result survives the page refresh that follows.
export function CreateKeyDialogs({ fields }: { fields: React.ReactNode }) {
  const [state, formAction, pending] = useActionState<KeyFormState, FormData>(
    createApiKeyAction,
    { error: null, created: null },
  );

  useEffect(() => {
    if (!state.created) return;
    document.getElementById(CREATE_ID)?.hidePopover?.();
    document.getElementById(CREATED_ID)?.showPopover?.();
  }, [state.created]);

  return (
    <>
      <div id={CREATE_ID} popover="auto" className="slip slip-wide">
        <SlipHeader title="Create an API key" target={CREATE_ID} />
        <div className="mt-4 flex flex-col gap-5">
          {state.error ? (
            <p role="alert" className="text-sm text-danger">
              {state.error}
            </p>
          ) : null}
          <form action={formAction} className="flex flex-col gap-5">
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-faint">Name</span>
              <input
                name="label"
                required
                maxLength={60}
                placeholder="release-bot"
                autoComplete="off"
                className="ruled-input w-full"
              />
            </label>
            <label className="flex flex-col gap-1.5">
              <span className="text-xs font-semibold text-faint">Expires</span>
              <select
                name="expiry"
                defaultValue="1y"
                className="ruled-input w-full"
              >
                <option value="30d">In 30 days</option>
                <option value="90d">In 90 days</option>
                <option value="1y">In 1 year</option>
                <option value="never">Never</option>
              </select>
            </label>
            {fields}
            <button
              type="submit"
              disabled={pending}
              className="stamp stamp-agent self-start"
            >
              {pending ? "Creating…" : "Create API key"}
            </button>
          </form>
        </div>
      </div>

      <div id={CREATED_ID} popover="auto" className="slip slip-wide">
        <SlipHeader title="API key created" target={CREATED_ID} />
        {state.created ? (
          <div className="mt-4 flex flex-col gap-3">
            <p className="text-sm font-semibold">
              Copy "{state.created.label}" now — it won't be shown again.
            </p>
            <div className="flex items-center justify-between gap-4 rounded-md border border-rule bg-shade px-4 py-3.5">
              <code className="break-all font-mono text-[0.9rem]">
                {state.created.token}
              </code>
              <span className="shrink-0">
                <CopyButton text={state.created.token} label="Copy API key" />
              </span>
            </div>
            <p className="text-sm text-faint">
              {state.created.expiresAt
                ? `Expires ${state.created.expiresAt}.`
                : "Never expires."}{" "}
              Send it as <code>Authorization: Bearer …</code> to the server
              address.
            </p>
            <button
              type="button"
              className="stamp stamp-small self-start"
              popoverTarget={CREATED_ID}
              popoverTargetAction="hide"
            >
              Done
            </button>
          </div>
        ) : null}
      </div>
    </>
  );
}
