import type { Metadata } from "next";
import { Suspense } from "react";
import { AuditView } from "@/components/admin/audit";
import { LoadingState } from "@/components/ui/primitives";

export const metadata: Metadata = { title: "Audit log" };

export default function AuditPage() {
  return (
    <Suspense fallback={<LoadingState label="Loading audit log" />}>
      <AuditView />
    </Suspense>
  );
}
