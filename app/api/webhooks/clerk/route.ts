import { verifyWebhook } from "@clerk/nextjs/webhooks";
import type { NextRequest } from "next/server";
import { trackServer } from "@/lib/analytics";
import { anonymizeDeletedUser, syncUserFromClerk } from "@/lib/users";

type ClerkEmailAddress = {
  id: string;
  email_address: string;
  verification?: { status?: string } | null;
};

function primaryEmail(data: {
  email_addresses?: ClerkEmailAddress[];
  primary_email_address_id?: string | null;
}): { email: string; verified: boolean } | null {
  const addresses = data.email_addresses ?? [];
  const primary =
    addresses.find((a) => a.id === data.primary_email_address_id) ??
    addresses[0];
  if (!primary) return null;
  return {
    email: primary.email_address,
    verified: primary.verification?.status === "verified",
  };
}

export async function POST(req: NextRequest) {
  let evt: Awaited<ReturnType<typeof verifyWebhook>>;
  try {
    evt = await verifyWebhook(req);
  } catch {
    return new Response("invalid signature", { status: 400 });
  }

  switch (evt.type) {
    case "user.created":
    case "user.updated": {
      const primary = primaryEmail(evt.data);
      if (!primary) {
        // A user with no email can't be mirrored yet; user.updated will
        // arrive once one is added.
        return new Response("no email; skipped", { status: 200 });
      }
      const displayName =
        [evt.data.first_name, evt.data.last_name].filter(Boolean).join(" ") ||
        null;
      await syncUserFromClerk({
        id: evt.data.id,
        email: primary.email,
        displayName,
        avatarUrl: evt.data.image_url ?? null,
        emailVerified: primary.verified,
      });
      if (evt.type === "user.created") trackServer("sign_up");
      break;
    }
    case "user.deleted": {
      if (evt.data.id) {
        await anonymizeDeletedUser(evt.data.id);
      }
      break;
    }
    default:
      break;
  }

  return new Response("ok", { status: 200 });
}
