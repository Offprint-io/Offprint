import { getLifecycleStats } from "@/ee/lib/lifecycle";

// Cloud edition: paid walls hit and product emails sent, on /admin.
export async function LifecycleCards() {
  const life = await getLifecycleStats();
  const n = (v: number) => v.toLocaleString();
  return (
    <>
      <div className="card card-flush">
        <div className="card-head">
          <h2 className="app-section-title">Paid walls hit (30 days)</h2>
        </div>
        {life.signals.length ? (
          life.signals.map((x) => (
            <div key={x.kind} className="card-row justify-between">
              <span className="min-w-0 truncate">
                {x.kind.replaceAll("_", " ")}
              </span>
              <span className="tabular-nums text-faint">
                {n(x.n)} times · {n(x.users)} accounts
              </span>
            </div>
          ))
        ) : (
          <p className="p-5 text-sm text-faint">
            No one has hit a paid feature yet.
          </p>
        )}
      </div>
      <div className="card card-flush">
        <div className="card-head">
          <h2 className="app-section-title">Product emails (30 days)</h2>
        </div>
        {life.emails.length ? (
          life.emails.map((x) => (
            <div
              key={`${x.kind}:${x.outcome}`}
              className="card-row justify-between"
            >
              <span className="min-w-0 truncate">
                {x.kind.replaceAll("_", " ")}
              </span>
              <span className="tabular-nums text-faint">
                {n(x.n)} {x.outcome}
              </span>
            </div>
          ))
        ) : (
          <p className="p-5 text-sm text-faint">
            None yet. Sending starts when LIFECYCLE_EMAILS is on.
          </p>
        )}
      </div>
    </>
  );
}
