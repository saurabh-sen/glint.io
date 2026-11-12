"use client";

import { useEffect, useId, useRef, type ReactNode } from "react";

export const btn = {
  base: "inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-50",
  primary: "bg-accent text-accent-fg hover:opacity-90",
  secondary: "border border-line bg-card text-fg hover:bg-subtle",
  danger: "bg-bad text-white hover:opacity-90",
  ghost: "text-muted hover:bg-subtle hover:text-fg",
};

export const fieldBase =
  "rounded-md border border-line bg-card px-2.5 py-1.5 text-sm text-fg placeholder:text-muted/70 focus:border-accent focus:outline-none";
export const inputCls = `w-full ${fieldBase}`;
/** Inline (auto-width) field for toolbars. */
export const inlineInputCls = `w-auto ${fieldBase}`;

export function Button({
  variant = "secondary",
  className = "",
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & { variant?: keyof Omit<typeof btn, "base"> }) {
  return <button type="button" className={`${btn.base} ${btn[variant]} ${className}`} {...props} />;
}

export function Spinner({ label = "Loading" }: { label?: string }) {
  return (
    <span role="status" className="inline-flex items-center gap-2 text-sm text-muted">
      <span aria-hidden className="h-4 w-4 animate-spin rounded-full border-2 border-line border-t-accent" />
      <span>{label}…</span>
    </span>
  );
}

export function LoadingState({ label }: { label?: string }) {
  return (
    <div className="flex min-h-32 items-center justify-center p-6">
      <Spinner label={label} />
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="flex min-h-32 flex-col items-center justify-center gap-1 p-6 text-center">
      <p className="text-sm font-medium">{title}</p>
      {children && <div className="text-sm text-muted">{children}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message = error instanceof Error ? error.message : String(error);
  return (
    <div role="alert" className="flex flex-col items-start gap-2 rounded-md border border-bad/40 bg-bad/5 p-4 text-sm">
      <p className="font-medium text-bad">Couldn&apos;t load this</p>
      <p className="text-muted">{message}</p>
      {onRetry && (
        <Button onClick={onRetry} className="mt-1">
          Try again
        </Button>
      )}
    </div>
  );
}

export function Notice({ tone, children }: { tone: "ok" | "bad" | "info"; children: ReactNode }) {
  const cls =
    tone === "ok"
      ? "border-ok/40 bg-ok/5 text-ok"
      : tone === "bad"
        ? "border-bad/40 bg-bad/5 text-bad"
        : "border-line bg-subtle text-fg";
  return (
    <div role={tone === "bad" ? "alert" : "status"} className={`rounded-md border px-3 py-2 text-sm ${cls}`}>
      {children}
    </div>
  );
}

const badgeTones: Record<string, string> = {
  green: "bg-ok/10 text-ok ring-ok/30",
  yellow: "bg-warn/10 text-warn ring-warn/30",
  red: "bg-bad/10 text-bad ring-bad/30",
  violet: "bg-accent-soft text-accent ring-accent/30",
  gray: "bg-subtle text-muted ring-line",
};

const toneFor: Record<string, keyof typeof badgeTones> = {
  confirmed: "violet",
  invited: "yellow",
  joined: "green",
  pending: "gray",
  unsubscribed: "red",
  active: "green",
  trialing: "violet",
  expired: "red",
  cancelled: "gray",
  past_due: "yellow",
  refunded: "red",
  suspended: "red",
  deleted: "red",
  none: "gray",
  byok: "gray",
  on_device: "violet",
};

export function Badge({ value, tone }: { value: string; tone?: keyof typeof badgeTones }) {
  const t = tone ?? toneFor[value] ?? "gray";
  return (
    <span className={`inline-flex items-center whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium ring-1 ring-inset ${badgeTones[t]}`}>
      {value.replace(/_/g, " ")}
    </span>
  );
}

/** In-page modal confirm dialog (no window.confirm). */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel = "Confirm",
  tone = "primary",
  busy = false,
  confirmDisabled = false,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  children?: ReactNode;
  confirmLabel?: string;
  tone?: "primary" | "danger";
  busy?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef(onCancel);
  useEffect(() => {
    cancelRef.current = onCancel;
  });

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const first = panelRef.current?.querySelector<HTMLElement>("input, textarea, select, button");
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") cancelRef.current();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, [open]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={onCancel}>
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="w-full max-w-md rounded-lg border border-line bg-card p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="text-base font-semibold">
          {title}
        </h2>
        {children && <div className="mt-2 space-y-3 text-sm text-muted">{children}</div>}
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={onCancel} disabled={busy}>
            Cancel
          </Button>
          <Button variant={tone} onClick={onConfirm} disabled={busy || confirmDisabled}>
            {busy ? "Working…" : confirmLabel}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function Pagination({
  page,
  pageSize,
  total,
  onPage,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  return (
    <nav aria-label="Pagination" className="flex items-center justify-between gap-3 px-1 py-2 text-sm text-muted">
      <span>
        {from}–{to} of {total}
      </span>
      <div className="flex items-center gap-2">
        <Button onClick={() => onPage(page - 1)} disabled={page <= 1} aria-label="Previous page">
          ← Prev
        </Button>
        <span>
          Page {page} of {pages}
        </span>
        <Button onClick={() => onPage(page + 1)} disabled={page >= pages} aria-label="Next page">
          Next →
        </Button>
      </div>
    </nav>
  );
}

export function Card({ title, actions, children, className = "" }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`rounded-lg border border-line bg-card ${className}`}>
      {(title || actions) && (
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-2.5">
          {title && <h2 className="text-sm font-semibold">{title}</h2>}
          {actions}
        </header>
      )}
      <div className="p-4">{children}</div>
    </section>
  );
}

export const thCls = "whitespace-nowrap px-3 py-2 text-left text-xs font-medium uppercase tracking-wide text-muted";
export const tdCls = "whitespace-nowrap px-3 py-2 text-sm";
