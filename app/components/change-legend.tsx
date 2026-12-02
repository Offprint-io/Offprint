// What the change marks mean, shown with the marks themselves, in the ink of
// whoever made the revision.
export function ChangeLegend({
  authorKind,
  view,
}: {
  authorKind: "agent" | "human";
  view: "marked" | "side";
}) {
  return (
    <div
      className={`chg-legend ${authorKind === "agent" ? "changes-agent" : "changes-human"}`}
    >
      <ul>
        {view === "marked" ? (
          <>
            <li>
              <span
                className="chg-swatch chg-swatch-added"
                aria-hidden="true"
              />
              New passage
            </li>
            <li>
              <span
                className="chg-swatch chg-swatch-changed"
                aria-hidden="true"
              />
              Edited passage
            </li>
          </>
        ) : null}
        <li>
          <ins className="chg-ins">new words</ins>
        </li>
        <li>
          <del className="chg-del">removed words</del>
        </li>
      </ul>
    </div>
  );
}
