"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { Notice, btn, inputCls } from "@/components/ui/primitives";
import { errorMessage } from "@/lib/api";
import { signIn, useSession } from "@/lib/auth";

/** Where to go after sign-in: `?next=` if it is an admin path, else the dashboard. */
export function nextPath(search: string): string {
  const next = new URLSearchParams(search).get("next");
  return next && next.startsWith("/admin") && !next.startsWith("/admin/login") ? next : "/admin";
}

export function LoginForm() {
  const router = useRouter();
  const session = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (session) router.replace(nextPath(window.location.search));
  }, [session, router]);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await signIn(email, password);
      router.replace(nextPath(window.location.search));
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} noValidate className="mt-6 space-y-4 rounded-lg border border-line bg-card p-5">
      <div>
        <label htmlFor="admin-email" className="mb-1 block text-sm font-medium">
          Email
        </label>
        <input id="admin-email" type="email" autoComplete="username" className={inputCls} value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <div>
        <label htmlFor="admin-password" className="mb-1 block text-sm font-medium">
          Password
        </label>
        <input
          id="admin-password"
          type="password"
          autoComplete="current-password"
          className={inputCls}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
      </div>
      {error && <Notice tone="bad">{error}</Notice>}
      <button type="submit" disabled={busy} className={`${btn.base} ${btn.primary} w-full py-2`}>
        {busy ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
