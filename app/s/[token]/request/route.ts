import { type NextRequest, NextResponse } from "next/server";
import { requestReaderLink } from "@/lib/share-links";

// "Send me a link" at a restricted link's gate. A plain form POST (the
// reading view ships no JavaScript); the answer is the same whether or not
// the address is on the list, so the gate never reveals who it's for.
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ token: string }> },
) {
  const { token } = await params;
  const form = await req.formData();
  const email = String(form.get("email") ?? "").slice(0, 254);
  try {
    await requestReaderLink(token, email);
  } catch (err) {
    console.error("reader link request failed", err);
  }
  return NextResponse.redirect(
    new URL(`/s/${encodeURIComponent(token)}?sent=1`, req.url),
    303,
  );
}
