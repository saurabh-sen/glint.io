import type { Metadata } from "next";
import { Suspense } from "react";
import { SimplePage } from "@/components/landing/chrome";
import { TokenAction, TokenFallback } from "@/components/landing/token-action";

export const metadata: Metadata = { title: "Email confirmation", robots: { index: false } };

export default function ConfirmPage() {
  return (
    <SimplePage title="Email confirmation">
      <Suspense fallback={<TokenFallback />}>
        <TokenAction kind="confirm" />
      </Suspense>
    </SimplePage>
  );
}
