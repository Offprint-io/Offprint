import { SITE_URL } from "@/lib/site";

// The one HTML sheet every Offprint email is set on (DESIGN.md): white stock,
// ink type, hairline rules, and a cerulean plate for the single action.
// Email clients ignore stylesheets and SVG, so everything is inline styles on
// tables, the logo is a hosted PNG, and the fonts fall back to Georgia and
// Helvetica where Literata and Libre Franklin aren't installed.

const INK = "#253031";
const INK_FAINT = "#5b696b";
const AGENT = "#2978a0";
const HUMAN = "#315659";
const RULE = "#dfe2e2"; // --rule (ink at 16%) flattened onto white
const RULE_STRONG = "#929898"; // --rule-strong flattened onto white

const SERIF = "Literata, Georgia, 'Times New Roman', serif";
const SANS = "'Libre Franklin', 'Helvetica Neue', Helvetica, Arial, sans-serif";

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export type EmailLink = { label: string; url: string; description?: string };

export type EmailContent = {
  // Inbox preview text, hidden in the body.
  preview: string;
  // The slug line above the heading: a fact, never a slogan.
  slug: string;
  heading: string;
  paragraphs: string[];
  // A short list of links after the paragraphs (guides, next steps).
  links?: EmailLink[];
  // Further titled link lists after the first (e.g. what a paid plan adds).
  sections?: Array<{ heading: string; intro?: string; links: EmailLink[] }>;
  // Quoted matter, e.g. a comment's excerpt, set off with a left rule.
  quote?: { text: string; attribution?: string };
  // Omitted in personal notes, which have no button.
  action?: { label: string; url: string };
  // "personal": a plain note from a person, no masthead, heading or button,
  // signed off with `signature`. Reads like a regular email.
  style?: "personal";
  signature?: string;
  // Small print under the action (expiry, who can see what).
  note?: string;
  // Why this email arrived, in the footer.
  reason: string;
  // Product emails only: a one-click way to stop them, in the footer.
  unsubscribeUrl?: string;
};

// Every field is plain text; this escapes it all.
export function renderEmail(content: EmailContent): {
  html: string;
  text: string;
} {
  return { html: renderHtml(content), text: renderText(content) };
}

function renderHtml(c: EmailContent): string {
  if (c.style === "personal") return renderPersonalHtml(c);
  const e = escapeHtml;
  const paragraphs = c.paragraphs
    .map(
      (p) =>
        `<p style="margin:0 0 16px;font-family:${SERIF};font-size:17px;line-height:1.65;color:${INK};">${e(p)}</p>`,
    )
    .join("");
  const quote = c.quote
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 24px;">
<tr><td style="border-left:3px solid ${RULE_STRONG};padding:2px 0 2px 16px;">
<p style="margin:0;font-family:${SERIF};font-size:17px;line-height:1.65;font-style:italic;color:${INK};white-space:pre-wrap;">${e(c.quote.text)}</p>
${c.quote.attribution ? `<p style="margin:8px 0 0;font-family:${SANS};font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:${HUMAN};font-weight:700;">${e(c.quote.attribution)}</p>` : ""}
</td></tr></table>`
    : "";
  const linkTable = (list: EmailLink[]) =>
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 24px;">
${list
  .map(
    (l) => `<tr><td style="padding:10px 0;border-top:1px solid ${RULE};">
<a href="${e(l.url)}" style="font-family:${SANS};font-size:15px;font-weight:700;color:${HUMAN};text-decoration:none;">${e(l.label)} &rarr;</a>${l.description ? `\n<p style="margin:4px 0 0;font-family:${SANS};font-size:14px;line-height:1.5;color:${INK_FAINT};">${e(l.description)}</p>` : ""}
</td></tr>`,
  )
  .join("\n")}
</table>`;
  const links = c.links?.length ? linkTable(c.links) : "";
  const sections = (c.sections ?? [])
    .map(
      (sec) =>
        `<h2 style="margin:12px 0 8px;font-family:${SERIF};font-size:21px;line-height:1.3;font-weight:500;color:${INK};">${e(sec.heading)}</h2>${sec.intro ? `\n<p style="margin:0 0 8px;font-family:${SERIF};font-size:17px;line-height:1.65;color:${INK};">${e(sec.intro)}</p>` : ""}
${linkTable(sec.links)}`,
    )
    .join("\n");
  const note = c.note
    ? `<p style="margin:20px 0 0;font-family:${SANS};font-size:13px;line-height:1.5;color:${INK_FAINT};">${e(c.note)}</p>`
    : "";
  if (!c.action) throw new Error("renderEmail: action is required");
  const url = e(c.action.url);

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only">
<meta name="supported-color-schemes" content="light">
<title>${e(c.heading)}</title>
<link href="https://fonts.googleapis.com/css2?family=Libre+Franklin:wght@400;700&family=Literata:opsz,wght@7..72,400;7..72,500&display=swap" rel="stylesheet">
<style>
:root { color-scheme: light only; }
a.plate:hover { background-color: #1f5f80 !important; }
@media (max-width: 600px) {
  .sheet { padding: 28px 20px !important; }
  .edge { padding-left: 20px !important; padding-right: 20px !important; }
}
</style>
</head>
<body style="margin:0;padding:0;background-color:#ffffff;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${e(c.preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#ffffff;">
<tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
<tr><td class="edge" style="padding:8px 40px 20px;border-bottom:1px solid ${RULE};">
<a href="${SITE_URL}" style="text-decoration:none;"><img src="${SITE_URL}/brand/email-logo.png?v=1" width="109" height="36" alt="Offprint" style="display:block;border:0;outline:none;width:109px;height:36px;"></a>
</td></tr>
<tr><td class="sheet" style="padding:36px 40px 32px;">
<p style="margin:0 0 12px;font-family:${SANS};font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:${INK_FAINT};">${e(c.slug)}</p>
<h1 style="margin:0 0 20px;font-family:${SERIF};font-size:30px;line-height:1.25;font-weight:500;letter-spacing:-0.02em;color:${INK};">${e(c.heading)}</h1>
${paragraphs}${links}${sections}${quote}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:12px 0 0;">
<tr><td bgcolor="${AGENT}" style="background-color:${AGENT};border-radius:3px;">
<a class="plate" href="${url}" style="display:inline-block;padding:14px 26px;font-family:${SANS};font-size:13px;font-weight:700;letter-spacing:0.12em;text-transform:uppercase;color:#ffffff;text-decoration:none;border-radius:3px;background-color:${AGENT};">${e(c.action.label)}</a>
</td></tr></table>
${note}
<p style="margin:28px 0 0;font-family:${SANS};font-size:12px;line-height:1.5;color:${INK_FAINT};">If the button doesn't work, paste this link into your browser:<br><a href="${url}" style="color:${HUMAN};text-decoration:underline;word-break:break-all;">${url}</a></p>
</td></tr>
<tr><td class="edge" style="padding:20px 40px 8px;border-top:1px solid ${RULE};">
<p style="margin:0 0 6px;font-family:${SANS};font-size:12px;line-height:1.5;color:${INK_FAINT};">${e(c.reason)}</p>${c.unsubscribeUrl ? `\n<p style="margin:0 0 6px;font-family:${SANS};font-size:12px;line-height:1.5;color:${INK_FAINT};"><a href="${e(c.unsubscribeUrl)}" style="color:${INK_FAINT};text-decoration:underline;">Unsubscribe from product emails</a></p>` : ""}
<p style="margin:0;font-family:${SANS};font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:${INK_FAINT};"><a href="${SITE_URL}" style="color:${INK_FAINT};text-decoration:none;">Offprint</a> &middot; A place for your AI agent to publish</p>
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

// A note from a person: body text and a signature, then the same footer.
function renderPersonalHtml(c: EmailContent): string {
  const e = escapeHtml;
  const body = [...c.paragraphs, ...(c.signature ? [c.signature] : [])]
    .map(
      (p) =>
        `<p style="margin:0 0 16px;font-family:${SANS};font-size:15px;line-height:1.6;color:${INK};">${e(p).replace(/\n/g, "<br>")}</p>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only">
<title>${e(c.heading)}</title>
</head>
<body style="margin:0;padding:0;background-color:#ffffff;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${e(c.preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#ffffff;">
<tr><td style="padding:24px 16px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
<tr><td style="padding:0 0 12px;">
${body}
</td></tr>
<tr><td style="padding:16px 0 0;border-top:1px solid ${RULE};">
${c.reason ? `<p style="margin:0 0 6px;font-family:${SANS};font-size:12px;line-height:1.5;color:${INK_FAINT};">${e(c.reason)}</p>\n` : ""}${c.unsubscribeUrl ? `<p style="margin:0;font-family:${SANS};font-size:12px;line-height:1.5;color:${INK_FAINT};"><a href="${e(c.unsubscribeUrl)}" style="color:${INK_FAINT};text-decoration:underline;">Unsubscribe from product emails</a></p>` : ""}
</td></tr>
</table>
</td></tr>
</table>
</body>
</html>`;
}

function renderText(c: EmailContent): string {
  if (c.style === "personal") {
    return [
      ...c.paragraphs,
      ...(c.signature ? [c.signature] : []),
      `—\n${[c.reason, c.unsubscribeUrl ? `Unsubscribe from product emails: ${c.unsubscribeUrl}` : ""].filter(Boolean).join("\n")}`,
    ].join("\n\n");
  }
  const parts = [c.heading, ...c.paragraphs];
  const linkLines = (list: EmailLink[]) =>
    list
      .map(
        (l) =>
          `- ${l.label}: ${l.url}${l.description ? `\n  ${l.description}` : ""}`,
      )
      .join("\n");
  if (c.links?.length) parts.push(linkLines(c.links));
  for (const sec of c.sections ?? []) {
    parts.push(
      [sec.heading, sec.intro, linkLines(sec.links)]
        .filter(Boolean)
        .join("\n\n"),
    );
  }
  if (c.quote) {
    parts.push(
      c.quote.text
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n") + (c.quote.attribution ? `\n— ${c.quote.attribution}` : ""),
    );
  }
  if (c.action) parts.push(`${c.action.label}: ${c.action.url}`);
  if (c.note) parts.push(c.note);
  parts.push(
    `—\n${c.reason}${c.unsubscribeUrl ? `\nUnsubscribe from product emails: ${c.unsubscribeUrl}` : ""}\nOffprint · ${SITE_URL}`,
  );
  return parts.join("\n\n");
}
