"use client";

import { devToken, devUidFromEmail } from "@glint/shared";
import { useSyncExternalStore } from "react";
import { z } from "zod";

/**
 * Placeholder admin auth (Sprint 1). The session is a dev bearer token `dev:<uid>:<email>:admin`
 * stored in localStorage. Firebase Auth replaces this module later: keep the exported surface
 * (`signIn`, `signOut`, `getToken`, `getSession`, `useSession`) and swap the implementation.
 */

export interface Session {
  email: string;
  uid: string;
  token: string;
}

export const SESSION_KEY = "glint.admin.session";

const SessionSchema = z.object({ email: z.string(), uid: z.string(), token: z.string().min(1) });

/** Stable, colon-free uid derived from the email (the dev token uses ":" as a separator). */
export const uidFromEmail = devUidFromEmail;

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedSession: Session | null = null;

function readRaw(): string | null {
  try {
    return window.localStorage.getItem(SESSION_KEY);
  } catch {
    return null;
  }
}

function emit() {
  for (const l of listeners) l();
}

export function getSession(): Session | null {
  if (typeof window === "undefined") return null;
  const raw = readRaw();
  if (raw === cachedRaw) return cachedSession;
  cachedRaw = raw;
  cachedSession = null;
  if (raw) {
    try {
      const parsed = SessionSchema.safeParse(JSON.parse(raw));
      if (parsed.success) cachedSession = parsed.data;
    } catch {
      cachedSession = null;
    }
  }
  return cachedSession;
}

export function getToken(): string | null {
  return getSession()?.token ?? null;
}

export const SignInInput = z.object({
  email: z.email("Enter a valid email address."),
  password: z.string().min(1, "Enter your password."),
});

/** Dev placeholder: any password works. Returns the new session. */
export async function signIn(email: string, password: string): Promise<Session> {
  const input = SignInInput.parse({ email: email.trim(), password });
  const uid = uidFromEmail(input.email);
  const session: Session = { email: input.email, uid, token: devToken(uid, input.email, true) };
  try {
    window.localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    throw new Error("Couldn't save your session. Allow site storage and try again.");
  }
  emit();
  return session;
}

export function signOut(): void {
  try {
    window.localStorage.removeItem(SESSION_KEY);
  } catch {
    // storage unavailable: nothing to clear
  }
  emit();
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key === SESSION_KEY) cb();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}

const noopSubscribe = () => () => {};

/** `undefined` until hydrated on the client, then the session or null. */
export function useSession(): Session | null | undefined {
  const hydrated = useSyncExternalStore(noopSubscribe, () => true, () => false);
  const session = useSyncExternalStore(subscribe, getSession, () => null);
  return hydrated ? session : undefined;
}
