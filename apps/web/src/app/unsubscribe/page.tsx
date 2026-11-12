import type { Metadata } from "next";
import { Suspense } from "react";
import { SimplePage } from "@/components/landing/chrome";
import { TokenAction, TokenFallback } from "@/components/landing/token-action";

export const metadata: Metadata = { title: "Unsubscribe", robots: { index: false } };

export default function UnsubscribePage() {
  return (
    <SimplePage title="Unsubscribe">
      <Suspense fallback={<TokenFallback />}>
        <TokenAction kind="unsubscribe" />
      </Suspense>
    </SimplePage>
  );
}
