import { type NextRequest, NextResponse } from "next/server";

const YEAR = 60 * 60 * 24 * 365;

// Analytics consent as a plain form POST + cookie, same as /theme: works
// without JavaScript. The cookie is set only by an explicit choice, and
// "denied" is remembered so the banner doesn't return on every page.
export async function POST(req: NextRequest) {
  const form = await req.formData();
  const choice = String(form.get("consent") ?? "");
  const referer = req.headers.get("referer");
  const back = new URL(referer ?? "/", req.url);
  const to = back.origin === req.nextUrl.origin ? back : new URL("/", req.url);
  const res = NextResponse.redirect(to, 303);
  if (choice === "granted" || choice === "denied") {
    res.cookies.set("consent", choice, {
      path: "/",
      maxAge: YEAR,
      sameSite: "lax",
    });
  } else {
    // "Reset": withdraw consent and bring the banner back.
    res.cookies.delete("consent");
  }
  return res;
}
