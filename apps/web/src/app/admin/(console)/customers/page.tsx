import type { Metadata } from "next";
import { Suspense } from "react";
import { CustomersView } from "@/components/admin/customers";
import { LoadingState } from "@/components/ui/primitives";

export const metadata: Metadata = { title: "Customers" };

export default function CustomersPage() {
  return (
    <Suspense fallback={<LoadingState label="Loading customers" />}>
      <CustomersView />
    </Suspense>
  );
}
