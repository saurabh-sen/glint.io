"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { Logo } from "@/components/landing/chrome";
import { Button, LoadingState } from "@/components/ui/primitives";
import { signOut, useSession } from "@/lib/auth";

const nav = [
  { href: "/admin", label: "Dashboard", icon: "M4 13h6V4H4Zm10 7h6v-9h-6ZM4 20h6v-4H4Zm10-11h6V4h-6Z" },
  { href: "/admin/leads", label: "Leads", icon: "M4 6h16M4 12h16M4 18h10" },
  { href: "/admin/customers", label: "Customers", icon: "M8 11a3 3 0 1 0 0-6 3 3 0 0 0 0 6Zm8 0a3 3 0 1 0 0-6M2 20c0-3 3-5 6-5s6 2 6 5m2-5c3 0 6 2 6 5" },
  { href: "/admin/audit", label: "Audit log", icon: "M6 3h9l4 4v14H6ZM9 12h7M9 16h7M9 8h3" },
  { href: "/admin/outbox", label: "Dev outbox", icon: "M3 7l9 6 9-6M3 7v11h18V7Z" },
];

export function isActive(pathname: string, href: string) {
  return href === "/admin" ? pathname === "/admin" : pathname === href || pathname.startsWith(`${href}/`);
}

export function AdminShell({ children }: { children: ReactNode }) {
  const session = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    if (session === null) router.replace(`/admin/login?next=${encodeURIComponent(pathname)}`);
  }, [session, router, pathname]);

  if (!session) return <LoadingState label={session === null ? "Redirecting to sign in" : "Checking session"} />;

  return (
    <div className="flex min-h-screen flex-col md:flex-row">
      <aside className="border-b border-line bg-card md:sticky md:top-0 md:h-screen md:w-56 md:shrink-0 md:border-b-0 md:border-r">
        <div className="flex h-12 items-center justify-between px-4">
          <Link href="/admin" aria-label="Admin home">
            <Logo />
          </Link>
          <button
            type="button"
            className="rounded p-1.5 text-muted hover:bg-subtle md:hidden"
            aria-expanded={menuOpen}
            aria-controls="admin-nav"
            onClick={() => setMenuOpen((o) => !o)}
          >
            Menu
          </button>
        </div>
        <nav id="admin-nav" aria-label="Admin" className={`${menuOpen ? "block" : "hidden"} px-2 pb-3 md:block`}>
          <ul className="space-y-0.5">
            {nav.map((n) => {
              const active = isActive(pathname, n.href);
              return (
                <li key={n.href}>
                  <Link
                    href={n.href}
                    aria-current={active ? "page" : undefined}
                    onClick={() => setMenuOpen(false)}
                    className={`flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm ${
                      active ? "bg-accent-soft font-medium text-accent" : "text-muted hover:bg-subtle hover:text-fg"
                    }`}
                  >
                    <svg viewBox="0 0 24 24" aria-hidden className="h-4 w-4">
                      <path d={n.icon} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                    {n.label}
                  </Link>
                </li>
              );
            })}
          </ul>
          <div className="mt-4 border-t border-line px-2.5 pt-3 text-xs text-muted md:absolute md:inset-x-2 md:bottom-3">
            <p className="truncate" title={session.email}>
              {session.email}
            </p>
            <Button
              variant="ghost"
              className="-ml-2 mt-1"
              onClick={() => {
                signOut();
                router.replace("/admin/login");
              }}
            >
              Log out
            </Button>
          </div>
        </nav>
      </aside>
      <main id="main" className="min-w-0 flex-1 p-4 md:p-6">
        {children}
      </main>
    </div>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}
