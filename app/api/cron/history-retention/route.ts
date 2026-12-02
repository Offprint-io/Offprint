import type { NextRequest } from "next/server";
import { applyHistoryRetention, ownersWithDocuments } from "@/lib/history";

// Daily (vercel.json): hide revisions past each owner's plan history limit,
// and restore any the plan now keeps. Vercel sends CRON_SECRET as a bearer
// token.
export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return new Response("unauthorized", { status: 401 });
  }
  let hidden = 0;
  let restored = 0;
  for (const ownerId of await ownersWithDocuments()) {
    const r = await applyHistoryRetention(ownerId);
    hidden += r.hidden;
    restored += r.restored;
  }
  return Response.json({ hidden, restored });
}
