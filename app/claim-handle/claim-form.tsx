"use client";

import { useActionState } from "react";
import { CrossMark } from "@/app/components/proof-marks";
import { claimHandle } from "./actions";

export function ClaimForm({ suggestedHandle }: { suggestedHandle: string }) {
  const [state, formAction, pending] = useActionState(claimHandle, {
    error: null,
  });

  return (
    <form action={formAction} className="flex flex-col gap-6">
      <label className="flex items-baseline gap-2">
        <span className="font-mono text-lg text-faint">@</span>
        <input
          name="handle"
          defaultValue={suggestedHandle}
          autoComplete="off"
          spellCheck={false}
          aria-label="Handle"
          className="ruled-input w-full text-lg"
        />
      </label>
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
        {pending ? "Setting…" : "Claim handle"}
      </button>
    </form>
  );
}
