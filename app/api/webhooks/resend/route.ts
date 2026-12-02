import type { NextRequest } from "next/server";
import {
  applyResendEvent,
  type ResendEvent,
  verifyResendSignature,
} from "@/lib/email-events";

// Resend delivery events (sent, delivered, delivery_delayed, opened,
// clicked, bounced, complained, failed) for product emails. Configure in
// Resend → Webhooks with this URL; the signing secret goes in
// RESEND_WEBHOOK_SECRET.
export async function POST(req: NextRequest) {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret) return new Response("not configured", { status: 503 });
  const body = await req.text();
  const headers = {
    id: req.headers.get("svix-id"),
    timestamp: req.headers.get("svix-timestamp"),
    signature: req.headers.get("svix-signature"),
  };
  if (!verifyResendSignature(secret, headers, body)) {
    return new Response("invalid signature", { status: 400 });
  }
  let event: ResendEvent;
  try {
    event = JSON.parse(body);
  } catch {
    return new Response("invalid json", { status: 400 });
  }
  if (typeof event?.type !== "string" || typeof event.data !== "object") {
    return new Response("invalid event", { status: 400 });
  }
  const result = await applyResendEvent(headers.id as string, event);
  return Response.json({ result });
}
