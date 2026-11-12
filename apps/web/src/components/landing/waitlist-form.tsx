"use client";

import { MacRam, WaitlistRequest } from "@glint/shared";
import { useId, useState, type FormEvent } from "react";
import { Captcha } from "@/components/captcha";
import { api as defaultApi, errorMessage, type ApiClient } from "@/lib/api";

type Fields = {
  email: string;
  name: string;
  useCase: string;
  macChip: string;
  macRam: string;
  consent: boolean;
};

const empty: Fields = { email: "", name: "", useCase: "", macChip: "", macRam: "", consent: false };

const ramLabels: Record<string, string> = {
  "8": "8 GB",
  "16": "16 GB",
  "24": "24 GB",
  "32+": "32 GB or more",
  unknown: "Not sure",
};

const chips = ["M1", "M1 Pro / Max", "M2", "M2 Pro / Max", "M3", "M3 Pro / Max", "M4", "M4 Pro / Max", "M5", "Intel", "Not sure"];

/** Reads `utm_source` / `utm_campaign` from a query string. */
export function readUtm(search: string): { utmSource?: string; utmCampaign?: string } {
  const sp = new URLSearchParams(search);
  const clip = (v: string | null) => (v ? v.slice(0, 100) : undefined);
  return { utmSource: clip(sp.get("utm_source")), utmCampaign: clip(sp.get("utm_campaign")) };
}

/** Builds the request body; empty optional strings become undefined so the zod schema accepts them. */
export function toWaitlistBody(f: Fields, turnstileToken: string | null, utm: { utmSource?: string; utmCampaign?: string }) {
  const opt = (v: string) => (v.trim() ? v.trim() : undefined);
  return {
    email: f.email.trim(),
    name: opt(f.name),
    useCase: opt(f.useCase),
    macChip: opt(f.macChip),
    macRam: opt(f.macRam),
    consent: f.consent,
    turnstileToken: turnstileToken ?? "",
    ...utm,
  };
}

const fieldMessages: Record<string, string> = {
  email: "Enter a valid email address.",
  consent: "Please agree so we can email you about the Beta.",
  turnstileToken: "Please verify you're human.",
  macRam: "Pick a RAM size from the list.",
};

export function WaitlistForm({ client = defaultApi }: { client?: ApiClient }) {
  const id = useId();
  const [fields, setFields] = useState<Fields>(empty);
  const [token, setToken] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<"idle" | "submitting" | "success" | "error">("idle");
  const [serverError, setServerError] = useState<string | null>(null);

  const set = <K extends keyof Fields>(key: K, value: Fields[K]) => {
    setFields((f) => ({ ...f, [key]: value }));
    setErrors((e) => {
      if (!e[key]) return e;
      const next = { ...e };
      delete next[key];
      return next;
    });
  };

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setServerError(null);
    const body = toWaitlistBody(fields, token, readUtm(window.location.search));
    const parsed = WaitlistRequest.safeParse(body);
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = String(issue.path[0] ?? "form");
        next[key] ??= fieldMessages[key] ?? issue.message;
      }
      setErrors(next);
      const firstKey = Object.keys(next)[0];
      document.getElementById(`${id}-${firstKey}`)?.focus();
      return;
    }
    setErrors({});
    setStatus("submitting");
    try {
      await client.joinWaitlist(parsed.data);
      setStatus("success");
    } catch (err) {
      setServerError(errorMessage(err));
      setStatus("error");
    }
  }

  if (status === "success") {
    return (
      <div role="status" className="rounded-2xl border border-ok/40 bg-ok/5 p-6 text-center sm:p-8">
        <p className="text-2xl" aria-hidden>
          ✉️
        </p>
        <h3 className="mt-2 text-xl font-semibold">Check your inbox to confirm</h3>
        <p className="mt-2 text-muted">
          We sent a confirmation link to <strong className="text-fg">{fields.email.trim()}</strong>. Confirm it to hold your spot. Invites go out in small batches.
        </p>
      </div>
    );
  }

  const label = "mb-1 block text-sm font-medium";
  const input =
    "w-full rounded-lg border border-line bg-card px-3 py-2 text-base text-fg placeholder:text-muted/70 focus:border-accent focus:outline-none aria-[invalid=true]:border-bad";
  const err = (key: string) =>
    errors[key] ? (
      <p id={`${id}-${key}-error`} className="mt-1 text-sm text-bad">
        {errors[key]}
      </p>
    ) : null;
  const a11y = (key: string) => ({
    id: `${id}-${key}`,
    "aria-invalid": errors[key] ? true : undefined,
    "aria-describedby": errors[key] ? `${id}-${key}-error` : undefined,
  });

  return (
    <form noValidate onSubmit={onSubmit} className="space-y-4 rounded-2xl border border-line bg-card p-5 shadow-sm sm:p-8" aria-label="Join the Glint Beta waitlist">
      <div>
        <label htmlFor={`${id}-email`} className={label}>
          Email <span className="text-bad" aria-hidden>*</span>
        </label>
        <input
          {...a11y("email")}
          type="email"
          autoComplete="email"
          required
          placeholder="you@example.com"
          className={input}
          value={fields.email}
          onChange={(e) => set("email", e.target.value)}
        />
        {err("email")}
      </div>
      <div>
        <label htmlFor={`${id}-name`} className={label}>
          Name
        </label>
        <input {...a11y("name")} autoComplete="name" className={input} value={fields.name} maxLength={100} onChange={(e) => set("name", e.target.value)} />
        {err("name")}
      </div>
      <div>
        <label htmlFor={`${id}-useCase`} className={label}>
          What would you use Glint for?
        </label>
        <textarea
          {...a11y("useCase")}
          rows={3}
          maxLength={500}
          placeholder="e.g. summarising PDFs, rewriting emails, finding files"
          className={input}
          value={fields.useCase}
          onChange={(e) => set("useCase", e.target.value)}
        />
        {err("useCase")}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <label htmlFor={`${id}-macChip`} className={label}>
            Mac chip
          </label>
          <select {...a11y("macChip")} className={input} value={fields.macChip} onChange={(e) => set("macChip", e.target.value)}>
            <option value="">Select…</option>
            {chips.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label htmlFor={`${id}-macRam`} className={label}>
            Memory (RAM)
          </label>
          <select {...a11y("macRam")} className={input} value={fields.macRam} onChange={(e) => set("macRam", e.target.value)}>
            <option value="">Select…</option>
            {MacRam.options.map((r) => (
              <option key={r} value={r}>
                {ramLabels[r] ?? r}
              </option>
            ))}
          </select>
          {err("macRam")}
        </div>
      </div>
      <div>
        <div className="flex items-start gap-2">
          <input
            {...a11y("consent")}
            type="checkbox"
            className="mt-1 h-4 w-4 accent-[var(--accent)]"
            checked={fields.consent}
            onChange={(e) => set("consent", e.target.checked)}
          />
          <label htmlFor={`${id}-consent`} className="text-sm text-muted">
            I agree to receive emails about the Glint Beta and accept the{" "}
            <a href="/privacy" className="underline hover:text-fg">
              privacy policy
            </a>
            . <span className="text-bad" aria-hidden>*</span>
          </label>
        </div>
        {err("consent")}
      </div>
      <div>
        <Captcha
          verified={token !== null}
          onToken={(t) => {
            setToken(t);
            setErrors((e) => {
              const next = { ...e };
              delete next.turnstileToken;
              return next;
            });
          }}
        />
        {errors.turnstileToken && <p className="mt-1 text-sm text-bad">{errors.turnstileToken}</p>}
      </div>
      {serverError && (
        <p role="alert" className="rounded-lg border border-bad/40 bg-bad/5 px-3 py-2 text-sm text-bad">
          {serverError}
        </p>
      )}
      <button
        type="submit"
        disabled={status === "submitting"}
        className="w-full rounded-full bg-accent px-5 py-3 text-base font-semibold text-accent-fg transition hover:opacity-90 disabled:opacity-60"
      >
        {status === "submitting" ? "Joining…" : "Join the waitlist"}
      </button>
      <p className="text-center text-xs text-muted">No spam. Unsubscribe with one click.</p>
    </form>
  );
}
