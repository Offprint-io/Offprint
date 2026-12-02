import type { NextRequest } from "next/server";
import { pruneAuditEvents } from "@/lib/audit";

// Daily (vercel.json): delete audit events past each account's plan
// retention. Vercel sends CRON_SECRET as a bearer token.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("unauthorized", { status: 401 });
  }
  return Response.json({ removed: await pruneAuditEvents() });
}
