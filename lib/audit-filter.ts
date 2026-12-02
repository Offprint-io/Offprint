import type { AuditFilter } from "@/lib/audit";

// The filter as it travels in a query string, shared by the page and the
// export so a download matches what is on screen.
export function auditFilterFromParams(
  params: Record<string, string | string[] | undefined>,
): AuditFilter {
  const one = (k: string) => {
    const v = params[k];
    const s = Array.isArray(v) ? v[0] : v;
    return s && s.trim() !== "" ? s.trim() : undefined;
  };
  const date = (k: string, endOfDay: boolean) => {
    const s = one(k);
    if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return undefined;
    const d = new Date(`${s}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) return undefined;
    return endOfDay ? new Date(d.getTime() + 86_400_000) : d;
  };
  return {
    credential: one("credential"),
    tool: one("tool"),
    writesOnly: one("writes") === "1",
    failuresOnly: one("failed") === "1",
    from: date("from", false),
    to: date("to", true),
  };
}
