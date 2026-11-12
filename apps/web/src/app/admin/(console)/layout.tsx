import { Suspense } from "react";
import { AdminShell } from "@/components/admin/shell";
import { LoadingState } from "@/components/ui/primitives";

export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<LoadingState label="Loading admin" />}>
      <AdminShell>{children}</AdminShell>
    </Suspense>
  );
}
