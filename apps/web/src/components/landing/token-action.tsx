"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/api";

type Kind = "confirm" | "unsubscribe";

const copy: Record<Kind, { loading: string; ok: string; okBody: string }> = {
  confirm: {
    loading: "Confirming your email",
    ok: "You're on the list!",
    okBody: "Your email is confirmed. We'll send your invite and download link when it's your turn.",
  },
  unsubscribe: {
    loading: "Unsubscribing",
    ok: "You've been unsubscribed.",
    okBody: "You won't get any more emails about the Glint Beta. Changed your mind? You can join again from the home page.",
  },
};

/** Calls the confirm / unsubscribe endpoint once with `?token=` and shows the result. */
export function TokenAction({ kind }: { kind: Kind }) {
  const token = useSearchParams().get("token");
  const [state, setState] = useState<{ status: "loading" | "ok" | "error"; message?: string }>({ status: "loading" });
  const started = useRef<string | null>(null);

  useEffect(() => {
    if (!token || started.current === token) return;
    started.current = token;
    const call = kind === "confirm" ? api.confirmEmail : api.unsubscribe;
    call(token).then(
      () => setState({ status: "ok" }),
      (err: unknown) => setState({ status: "error", message: errorMessage(err) }),
    );
  }, [kind, token]);

  if (!token) {
    return (
      <div role="alert" className="rounded-xl border border-bad/40 bg-bad/5 p-5">
        <p className="font-medium text-fg">This link is missing its token.</p>
        <p className="mt-1">Open the link from your email again, or copy the full address into your browser.</p>
      </div>
    );
  }
  if (state.status === "loading") {
    return (
      <p role="status" className="flex items-center gap-2">
        <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-line border-t-accent" />
        {copy[kind].loading}…
      </p>
    );
  }
  if (state.status === "error") {
    return (
      <div role="alert" className="rounded-xl border border-bad/40 bg-bad/5 p-5">
        <p className="font-medium text-fg">We couldn&apos;t complete that.</p>
        <p className="mt-1">{state.message}</p>
        <p className="mt-3 text-sm">
          The link may have expired or already been used. <Link href="/#waitlist" className="underline">Join the waitlist again</Link>.
        </p>
      </div>
    );
  }
  return (
    <div role="status" className="rounded-xl border border-ok/40 bg-ok/5 p-5">
      <p className="text-lg font-semibold text-fg">{copy[kind].ok}</p>
      <p className="mt-1">{copy[kind].okBody}</p>
      <Link href="/" className="mt-4 inline-block text-sm font-medium text-accent underline">
        Back to Glint
      </Link>
    </div>
  );
}

export function TokenFallback() {
  return <p className="text-muted">Loading…</p>;
}
