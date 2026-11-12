"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { api } from "@/lib/api";

export function DownloadLink() {
  const code = useSearchParams().get("code")?.trim();
  if (!code) {
    return (
      <div role="alert" className="rounded-xl border border-bad/40 bg-bad/5 p-5">
        <p className="font-medium text-fg">This download link is missing its invite code.</p>
        <p className="mt-1">
          Use the link from your invite email. Not invited yet? <Link href="/#waitlist" className="underline">Join the waitlist</Link>.
        </p>
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-line bg-card p-5">
      <p className="text-sm">
        Invite code <code className="rounded bg-subtle px-1.5 py-0.5 font-mono text-fg">{code}</code>
      </p>
      <a
        href={api.downloadUrl(code)}
        className="mt-4 inline-flex rounded-full bg-accent px-6 py-3 font-semibold text-accent-fg hover:opacity-90"
      >
        Download Glint for macOS
      </a>
      <p className="mt-3 text-xs">The link is personal and expires shortly after you open it. Request a fresh one by reopening this page.</p>
    </div>
  );
}
