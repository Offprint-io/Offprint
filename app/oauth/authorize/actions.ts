"use server";

import { redirect } from "next/navigation";
import { ToolError } from "@/lib/mcp/errors";
import {
  type AuthorizeParams,
  errorRedirectUrl,
  validateAuthorizeRequest,
} from "@/lib/oauth/authorize-request";
import { issueAuthorizationCode } from "@/lib/oauth/codes";
import { readRestrictionForm } from "@/lib/oauth/restriction-form";
import {
  assertScopingAllowed,
  validateRestriction,
} from "@/lib/personal-tokens";
import { ensureLocalUser } from "@/lib/viewer";

function paramsFromForm(formData: FormData): AuthorizeParams {
  const get = (k: string) => {
    const v = formData.get(k);
    return typeof v === "string" && v !== "" ? v : undefined;
  };
  return {
    client_id: get("client_id"),
    redirect_uri: get("redirect_uri"),
    response_type: get("response_type"),
    scope: get("scope"),
    state: get("state"),
    code_challenge: get("code_challenge"),
    code_challenge_method: get("code_challenge_method"),
    resource: get("resource"),
  };
}

// Everything is re-validated here — hidden form fields are as untrusted as
// query parameters.
export async function approveAuthorization(formData: FormData) {
  const user = await ensureLocalUser();
  if (!user || user.suspendedAt || user.deletedAt) {
    redirect("/sign-in");
  }

  const v = await validateAuthorizeRequest(paramsFromForm(formData));
  if (!v.ok) {
    if (v.fatal) redirect("/oauth/authorize/error");
    redirect(errorRedirectUrl(v));
  }

  // Scoping chosen on the consent screen (Pro): re-validated here, the form
  // fields are as untrusted as the query string.
  const picked = await readRestrictionForm(formData, v.scopes);
  let restriction = null;
  try {
    restriction = await validateRestriction(user.id, picked.restriction);
    await assertScopingAllowed(user.id, restriction, picked.scopes);
  } catch (err) {
    if (!(err instanceof ToolError)) throw err;
    const back = new URL("/oauth/authorize", "http://placeholder");
    for (const [k, val] of Object.entries(paramsFromForm(formData))) {
      if (val) back.searchParams.set(k, val);
    }
    back.searchParams.set("notice", err.message);
    redirect(`${back.pathname}${back.search}`);
  }

  const code = await issueAuthorizationCode({
    clientId: v.client.id,
    userId: user.id,
    redirectUri: v.redirectUri,
    scopes: picked.scopes,
    codeChallenge: v.codeChallenge,
    resource: v.resource,
    restriction,
  });

  const url = new URL(v.redirectUri);
  url.searchParams.set("code", code);
  if (v.state) url.searchParams.set("state", v.state);
  redirect(url.toString());
}

export async function denyAuthorization(formData: FormData) {
  const v = await validateAuthorizeRequest(paramsFromForm(formData));
  if (!v.ok) {
    if (v.fatal) redirect("/oauth/authorize/error");
    redirect(errorRedirectUrl(v));
  }
  const url = new URL(v.redirectUri);
  url.searchParams.set("error", "access_denied");
  url.searchParams.set("error_description", "The user declined the request.");
  if (v.state) url.searchParams.set("state", v.state);
  redirect(url.toString());
}
