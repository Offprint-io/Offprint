import type { NextRequest } from "next/server";
import { runLifecycle } from "@/ee/lib/lifecycle";
import { isCloud } from "@/lib/edition";

// Sends are paced under Resend's rate limit (~0.6 s each), so a full run of
// LIFECYCLE_MAX_PER_RUN needs more than the default function time.
export const maxDuration = 300;

// Daily (vercel.json): decide and send product emails (ee/lib/lifecycle.ts).
// A dry run unless LIFECYCLE_EMAILS=on. Vercel sends CRON_SECRET as a bearer
// token; the response lists handles and kinds only, never addresses.
export async function GET(req: NextRequest) {
  if (!isCloud()) return new Response("not found", { status: 404 });
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("unauthorized", { status: 401 });
  }
  return Response.json(await runLifecycle());
}
