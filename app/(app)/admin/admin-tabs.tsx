"use client";

import { usePathname } from "next/navigation";

const TABS = [
  { href: "/admin", label: "Dashboard" },
  { href: "/admin/users", label: "Users" },
  { href: "/admin/documents", label: "Documents" },
  { href: "/admin/outreach", label: "Outreach" },
  { href: "/admin/reports", label: "Reports" },
];

export function AdminTabs({ cloud }: { cloud: boolean }) {
  const pathname = usePathname();
  // Outreach (product emails) is cloud edition only.
  const tabs = cloud ? TABS : TABS.filter((t) => t.href !== "/admin/outreach");
  return (
    <nav
      aria-label="Admin sections"
      className="mt-6 flex gap-1 overflow-x-auto border-b border-rule"
    >
      {tabs.map((t) => {
        const active =
          t.href === "/admin"
            ? pathname === "/admin"
            : pathname.startsWith(t.href);
        return (
          <a
            key={t.href}
            href={t.href}
            aria-current={active ? "page" : undefined}
            className={`-mb-px whitespace-nowrap border-b-2 px-3.5 py-2.5 text-sm font-medium ${
              active
                ? "border-agent text-ink"
                : "border-transparent text-faint hover:text-ink"
            }`}
          >
            {t.label}
          </a>
        );
      })}
    </nav>
  );
}
