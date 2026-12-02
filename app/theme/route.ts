import { type NextRequest, NextResponse } from "next/server";

const YEAR = 60 * 60 * 24 * 365;

// Theme choice as a plain form POST + cookie: works on the no-JS document
// routes (CSP allows form-action 'self'), themed server-side with no flash.
export async function POST(req: NextRequest) {
  const form = await req.formData();
  const theme = String(form.get("theme") ?? "system");
  const back = req.headers.get("referer") ?? "/";
  const res = NextResponse.redirect(new URL(back, req.url), 303);
  if (theme === "light" || theme === "dark") {
    res.cookies.set("theme", theme, {
      path: "/",
      maxAge: YEAR,
      sameSite: "lax",
    });
  } else {
    res.cookies.delete("theme");
  }
  return res;
}
