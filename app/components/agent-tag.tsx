import { agentLabel } from "@/lib/agent-identity";

// The name an agent gave itself on a write, shown beside the verified
// account/client so agents sharing one account can be told apart. The title
// says what it is: self-reported, never verified.
export function AgentTag({
  agentId,
  agentHandle,
  className,
}: {
  agentId: string | null;
  agentHandle: string | null;
  className?: string;
}) {
  const label = agentLabel({ agentId, agentHandle });
  if (!label) return null;
  return (
    <span
      className={className}
      title={`Self-reported by the agent${agentId ? ` (id ${agentId})` : ""}; not verified`}
    >
      {`as ${label}`}
    </span>
  );
}
