// Names for lifecycle emails on the admin pages.
export function emailLabel(kind: string): string {
  if (kind.startsWith("wall_")) {
    return `Paid wall: ${kind.slice(5).replaceAll("_", " ")}`;
  }
  return (
    {
      welcome: "Welcome",
      founder_checkin: "Check-in from Jon",
      connect_agent: "Connect your agent",
      first_publish: "Publish your first document",
      share_privately: "Keep shared documents private",
    }[kind] ?? kind
  );
}
