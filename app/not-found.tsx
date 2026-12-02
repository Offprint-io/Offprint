import type { Metadata } from "next";
import { NotFoundView } from "@/app/components/not-found-view";

export const metadata: Metadata = {
  title: "Page not found · Offprint",
  robots: { index: false, follow: false },
};

export default function NotFound() {
  return <NotFoundView />;
}
