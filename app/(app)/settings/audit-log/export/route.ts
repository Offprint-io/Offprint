import type { NextRequest } from "next/server";
import { auditEventsToCsv, exportAuditEvents } from "@/lib/audit";
import { auditFilterFromParams } from "@/lib/audit-filter";
import { getEntitlements } from "@/lib/entitlements";
import { ensureLocalUser } from "@/lib/viewer";

// Download the audit log (Team): the same filter as the page, as CSV or JSON.
export async function GET(req: NextRequest) {
  const user = await ensureLocalUser();
  if (!user)
    return new Response("Sign in to download the audit log.", { status: 401 });
  const ent = await getEntitlements(user.id);
  if (!ent.auditExport) {
    return Response.json(
      {
        error: "forbidden",
        message: "Downloading the audit log is included with Team.",
      },
      { status: 403 },
    );
  }
  const params = Object.fromEntries(req.nextUrl.searchParams);
  const filter = auditFilterFromParams(params);
  const events = await exportAuditEvents(user.id, filter);
  const stamp = new Date().toISOString().slice(0, 10);
  if (params.format === "json") {
    return new Response(JSON.stringify({ events }, null, 2), {
      headers: {
        "content-type": "application/json",
        "content-disposition": `attachment; filename="offprint-audit-${stamp}.json"`,
        "cache-control": "no-store",
      },
    });
  }
  return new Response(auditEventsToCsv(events), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="offprint-audit-${stamp}.csv"`,
      "cache-control": "no-store",
    },
  });
}
