import { notFound } from "next/navigation";
import { isCloud } from "@/lib/edition";

// Cloud edition only (ee/, Offprint Commercial License). In the community
// edition these routes don't exist.
export default function SettingsCloudLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  if (!isCloud()) notFound();
  return children;
}
