// A document whose Markdown opens with an H1 identical to its title would
// render the title twice at adjacent scales (page chrome + content). Drop
// the content's copy and report its anchor id so the caller can drop the
// matching TOC entry — on a no-JS page a stripped heading's anchor is a
// silently dead link. Everything else passes through untouched.
export function stripLeadingDuplicateTitle(
  html: string,
  title: string,
): { html: string; strippedId: string | null } {
  const match = html.match(/^\s*<h1([^>]*)>([\s\S]*?)<\/h1>/);
  if (!match || match.index === undefined) return { html, strippedId: null };
  const text = match[2]
    .replace(/<[^>]+>/g, "")
    .trim()
    .toLowerCase();
  if (text !== title.trim().toLowerCase()) return { html, strippedId: null };
  const idMatch = match[1].match(/id="([^"]*)"/);
  return {
    html:
      html.slice(0, match.index) + html.slice(match.index + match[0].length),
    strippedId: idMatch?.[1] ?? "",
  };
}
