import type { Metadata } from "next";
import { Suspense } from "react";
import { CustomerDetailRoute } from "@/components/admin/customer-detail";
import { LoadingState } from "@/components/ui/primitives";

export const metadata: Metadata = { title: "Customer" };

export default function CustomerPage({ params }: PageProps<"/admin/customers/[userId]">) {
  return (
    <Suspense fallback={<LoadingState label="Loading customer" />}>
      <CustomerDetailRoute params={params} />
    </Suspense>
  );
}
