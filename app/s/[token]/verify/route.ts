import { type NextRequest, NextResponse } from "next/server";
import {
  READER_COOKIE_OPTIONS,
  readerCookieName,
  readerCookieValue,
  resolveShareLink,
  verifyReader,
} from "@/lib/share-links";

// The emailed link for a restricted share link's invitee: a valid signature
// proves the address, sets the reading cookie, and lands on the document. A
// bad or expired one lands on the gate, which offers a fresh link.
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const path = `/s/${encodeURIComponent(token)}`;
  const v = req.nextUrl.searchParams.get("v") ?? "";
  const resolved = await resolveShareLink(token);
  const invitee =
    resolved?.link.restricted && v
      ? await verifyReader(resolved.link, v)
      : null;
  if (!resolved || !invitee) {
    return NextResponse.redirect(new URL(`${path}?expired=1`, req.url), 303);
  }
  const res = NextResponse.redirect(new URL(path, req.url), 303);
  res.cookies.set(
    readerCookieName(resolved.link.id),
    readerCookieValue(resolved.link.id, invitee.id),
    { ...READER_COOKIE_OPTIONS, path },
  );
  return res;
}
