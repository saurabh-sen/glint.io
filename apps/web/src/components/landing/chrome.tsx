import Link from "next/link";
import type { ReactNode } from "react";

export function Logo({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 font-semibold tracking-tight ${className}`}>
      <svg viewBox="0 0 24 24" aria-hidden className="h-5 w-5">
        <defs>
          <radialGradient id="glint-logo" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#fff" />
            <stop offset="45%" stopColor="#ffd97a" />
            <stop offset="100%" stopColor="#24c8db" />
          </radialGradient>
        </defs>
        <path d="M12 1.5 14.2 9.8 22.5 12l-8.3 2.2L12 22.5l-2.2-8.3L1.5 12l8.3-2.2Z" fill="url(#glint-logo)" />
      </svg>
      Glint
    </span>
  );
}

export function SiteHeader() {
  return (
    <header className="sticky top-0 z-40 border-b border-line/60 bg-bg/80 backdrop-blur">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between px-4 sm:px-6">
        <Link href="/" aria-label="Glint home">
          <Logo />
        </Link>
        <nav aria-label="Main" className="flex items-center gap-1 text-sm sm:gap-4">
          <Link href="/#how" className="hidden px-2 py-1 text-muted hover:text-fg sm:inline">How it works</Link>
          <Link href="/#features" className="hidden px-2 py-1 text-muted hover:text-fg sm:inline">Features</Link>
          <Link href="/#pricing" className="hidden px-2 py-1 text-muted hover:text-fg sm:inline">Pricing</Link>
          <Link href="/#faq" className="hidden px-2 py-1 text-muted hover:text-fg sm:inline">FAQ</Link>
          <Link href="/#waitlist" className="rounded-full bg-accent px-3.5 py-1.5 font-medium text-accent-fg hover:opacity-90">
            Join the Beta
          </Link>
        </nav>
      </div>
    </header>
  );
}

export function SiteFooter() {
  return (
    <footer className="mt-auto border-t border-line">
      <div className="mx-auto flex max-w-6xl flex-col items-start justify-between gap-4 px-4 py-8 text-sm text-muted sm:flex-row sm:items-center sm:px-6">
        <div className="flex items-center gap-3">
          <Logo className="text-fg" />
          <span>Tell your Mac what to do.</span>
        </div>
        <nav aria-label="Legal" className="flex gap-4">
          <Link href="/privacy" className="hover:text-fg">Privacy</Link>
          <Link href="/terms" className="hover:text-fg">Terms</Link>
          <span>© {2026} Glint</span>
        </nav>
      </div>
    </footer>
  );
}

/** Narrow centred page used by confirm / unsubscribe / download / legal pages. */
export function SimplePage({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main id="main" className="mx-auto w-full max-w-2xl flex-1 px-4 py-16 sm:px-6">
        <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
        <div className="mt-6 space-y-4 leading-7 text-muted">{children}</div>
      </main>
      <SiteFooter />
    </>
  );
}
