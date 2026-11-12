import type { Metadata } from "next";
import { Suspense } from "react";
import { SimplePage } from "@/components/landing/chrome";
import { DownloadLink } from "@/components/landing/download-link";

export const metadata: Metadata = { title: "Download Glint", robots: { index: false } };

export default function DownloadPage() {
  return (
    <SimplePage title="Download Glint">
      <p>You&apos;re invited to the Glint Beta. Here&apos;s how to get set up:</p>
      <ol className="list-decimal space-y-2 pl-5">
        <li>Download the app below and open the <strong className="text-fg">.dmg</strong>.</li>
        <li>Drag Glint into your Applications folder and open it.</li>
        <li>Sign in with the email that received this invite. Your invite code is applied automatically.</li>
        <li>Pick a plan: <strong className="text-fg">Bring your own key</strong> (free) or <strong className="text-fg">On-device</strong> (7 days free).</li>
        <li>Grant Accessibility access when asked, then hold <kbd className="rounded border border-line bg-card px-1 font-mono text-sm">fn</kbd> and click anywhere.</li>
      </ol>
      <Suspense fallback={<p>Loading your download…</p>}>
        <DownloadLink />
      </Suspense>
    </SimplePage>
  );
}
