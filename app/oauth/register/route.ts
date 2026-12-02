import type { NextRequest } from "next/server";
import { registerDcrClient } from "@/lib/oauth/clients";
import { corsJson, corsOptions } from "@/lib/oauth/http";

// RFC 7591 dynamic client registration. Public and unauthenticated by
// protocol; rate-limited per IP, and inert until a user consents (SPEC §5.3).
export async function POST(req: NextRequest) {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return corsJson(
      {
        error: "invalid_client_metadata",
        error_description: "Body must be JSON.",
      },
      { status: 400 },
    );
  }
  if (typeof body !== "object" || body === null) {
    return corsJson(
      {
        error: "invalid_client_metadata",
        error_description: "Body must be a JSON object.",
      },
      { status: 400 },
    );
  }

  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? null;
  const result = await registerDcrClient(body, ip);
  if (!result.ok) {
    return corsJson(
      { error: result.error, error_description: result.description },
      { status: result.status },
    );
  }

  return corsJson(
    {
      client_id: result.client.clientId,
      client_name: result.client.clientName,
      redirect_uris: result.client.redirectUris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      client_id_issued_at: Math.floor(result.client.createdAt.getTime() / 1000),
    },
    { status: 201 },
  );
}

export function OPTIONS() {
  return corsOptions();
}
