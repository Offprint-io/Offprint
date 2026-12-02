import type { NextRequest } from "next/server";
import { corsJson, corsOptions } from "@/lib/oauth/http";
import { revokeTokenByValue } from "@/lib/oauth/tokens";

// RFC 7009. Always 200 — revocation must not leak whether a token existed.
export async function POST(req: NextRequest) {
  let form: URLSearchParams;
  try {
    form = new URLSearchParams(await req.text());
  } catch {
    return corsJson({}, { status: 200 });
  }
  const token = form.get("token");
  if (token) {
    await revokeTokenByValue(token);
  }
  return corsJson({}, { status: 200 });
}

export function OPTIONS() {
  return corsOptions();
}
