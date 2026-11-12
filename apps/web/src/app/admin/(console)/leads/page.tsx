import type { Metadata } from "next";
import { Suspense } from "react";
import { LeadsView } from "@/components/admin/leads";
import { LoadingState } from "@/components/ui/primitives";

export const metadata: Metadata = { title: "Leads" };

export default function LeadsPage() {
  return (
    <Suspense fallback={<LoadingState label="Loading leads" />}>
      <LeadsView />
    </Suspense>
  );
}
