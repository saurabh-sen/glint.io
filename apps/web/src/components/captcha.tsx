"use client";

import { useId } from "react";

/**
 * Placeholder captcha (Sprint 1). Checking the box yields the dev token `dev-ok`, which the
 * placeholder verifier on the API accepts. Cloudflare Turnstile replaces this component later:
 * keep the `onToken(token | null)` contract and render the Turnstile widget with
 * NEXT_PUBLIC_TURNSTILE_SITE_KEY instead.
 */
export const DEV_CAPTCHA_TOKEN = "dev-ok";

export function Captcha({ onToken, verified }: { onToken: (token: string | null) => void; verified: boolean }) {
  const id = useId();
  return (
    <div className="inline-flex items-center gap-3 rounded-md border border-line bg-subtle px-3 py-2">
      <input
        id={id}
        type="checkbox"
        className="h-4 w-4 accent-[var(--accent)]"
        checked={verified}
        onChange={(e) => onToken(e.target.checked ? DEV_CAPTCHA_TOKEN : null)}
      />
      <label htmlFor={id} className="text-sm">
        Verify you&apos;re human
      </label>
      <span className="text-[10px] uppercase tracking-wide text-muted">dev captcha</span>
    </div>
  );
}
