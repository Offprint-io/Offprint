// The running head's trail: every page names where it sits and links every
// ancestor. Slug voice throughout; literal crumbs (paths, user-given names)
// drop the caps and tracking per the Slug Rule.

export type Crumb = {
  label: string;
  href?: string;
  literal?: boolean;
};

export function Breadcrumbs({ crumbs }: { crumbs: Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="slug min-w-0 truncate">
      <a href="/" className="hover:text-ink">
        <strong>Offprint</strong>
      </a>
      {crumbs.map((c) => {
        const literal = c.literal ? " normal-case tracking-normal" : "";
        return (
          <span key={`${c.label}:${c.href ?? ""}`}>
            {" · "}
            {c.href ? (
              <a href={c.href} className={`hover:text-ink${literal}`}>
                {c.label}
              </a>
            ) : (
              <span className={`text-ink${literal}`} aria-current="page">
                {c.label}
              </span>
            )}
          </span>
        );
      })}
    </nav>
  );
}
