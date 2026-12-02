// Handle namespace rules. Handles live at /@handle, so anything that is (or
// may become) a top-level route must be reserved.
const RESERVED = new Set([
  "admin",
  "api",
  "abuse",
  "billing",
  "connect",
  "d",
  "dashboard",
  "docs",
  "faq",
  "help",
  "invite",
  "login",
  "logout",
  "mcp",
  "oauth",
  "offprint",
  "pricing",
  "privacy",
  "projects",
  "settings",
  "sign-in",
  "sign-up",
  "sse",
  "support",
  "terms",
  "www",
]);

export const HANDLE_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

export function validateHandle(handle: string): string | null {
  if (handle.length < 2 || handle.length > 32) {
    return "Handle must be 2–32 characters.";
  }
  if (!HANDLE_PATTERN.test(handle)) {
    return "Handle may contain lowercase letters, digits, and hyphens, and cannot start or end with a hyphen.";
  }
  if (RESERVED.has(handle) || handle.startsWith("deleted-")) {
    return "That handle is reserved.";
  }
  return null;
}

// Best-effort base for a provisional handle minted at user.created; the user
// picks their real handle in the claim flow.
export function handleBaseFromEmail(email: string): string {
  const local = email.split("@")[0] ?? "";
  const cleaned = local
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 24);
  return cleaned.length >= 2 && validateHandle(cleaned) === null
    ? cleaned
    : "user";
}
