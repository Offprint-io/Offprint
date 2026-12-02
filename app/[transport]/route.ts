import { createMcpHandler, withMcpAuth } from "mcp-handler";
import { registerTools } from "@/lib/mcp/tools";
import { verifyAccessToken } from "@/lib/oauth/tokens";
import { SITE_DESCRIPTION, SITE_URL } from "@/lib/site";

// What the server tells clients about itself at initialization. Directories
// (Smithery, Glama, Claude's) read the title, description, homepage, and icon
// from here. mcp-handler's type only names `name` and `version`, but the SDK's
// Implementation schema accepts the rest and passes it through.
const serverInfo = {
  name: "offprint",
  title: "Offprint",
  version: "1.0.0",
  description: SITE_DESCRIPTION,
  websiteUrl: SITE_URL,
  // The opaque tile reads on any background, so it leads for clients that
  // ignore `theme`; the transparent mark is for light backgrounds.
  icons: [
    {
      src: `${SITE_URL}/brand/apple-touch-icon.png`,
      mimeType: "image/png",
      sizes: ["180x180"],
    },
    {
      src: `${SITE_URL}/brand/icon-light-180.png`,
      mimeType: "image/png",
      sizes: ["180x180"],
      theme: "light",
    },
  ],
};

const handler = createMcpHandler((server) => registerTools(server), {
  serverInfo,
});

const authHandler = withMcpAuth(handler, verifyAccessToken, {
  required: true,
  resourceMetadataPath: "/.well-known/oauth-protected-resource/mcp",
});

// [transport] matches every top-level path, but only /mcp is the server.
// Anything else is a plain 404 — not a 401 auth challenge — so crawlers and
// mistyped links see a missing page rather than a login wall.
async function route(
  req: Request,
  { params }: { params: Promise<{ transport: string }> },
) {
  const { transport } = await params;
  if (transport !== "mcp") {
    return new Response("Not found", { status: 404 });
  }
  return authHandler(req);
}

export { route as GET, route as POST };
export const maxDuration = 60;
