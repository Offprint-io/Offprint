import { type NextRequest, NextResponse } from "next/server";
import {
  checkSharePassword,
  resolveShareLink,
  unlockCookieName,
  unlockCookieValue,
} from "@/lib/share-links";

// Unlock a password-protected share link. A plain form POST (the reading
// view ships no JavaScript, so server actions aren't available); the 303
// sends the reader back to the link with the unlock cookie set.
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const path = `/s/${encodeURIComponent(token)}`;
  const form = await req.formData();
  const password = String(form.get("password") ?? "");

  const resolved = await resolveShareLink(token);
  if (!resolved) return NextResponse.redirect(new URL(path, req.url), 303);
  if (!(await checkSharePassword(resolved.link, password))) {
    return NextResponse.redirect(new URL(`${path}?wrong=1`, req.url), 303);
  }
  const res = NextResponse.redirect(new URL(path, req.url), 303);
  res.cookies.set(
    unlockCookieName(resolved.link.id),
    unlockCookieValue(resolved.link),
    {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path,
      maxAge: 12 * 60 * 60,
    },
  );
  return res;
}
