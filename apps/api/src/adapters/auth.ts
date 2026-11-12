import { DEV_TOKEN_PREFIX } from "@glint/shared";

export type AuthUser = { uid: string; email: string; admin: boolean };

/** Verifies a bearer token. Placeholder: dev tokens. Later: Firebase ID tokens (admin = custom claim). */
export interface AuthVerifier {
  verify(token: string): Promise<AuthUser | null>;
}

/** AUTH_DRIVER=dev: accepts `dev:<uid>:<email>[:admin]` (see `devToken()` in @glint/shared). */
export class DevAuthVerifier implements AuthVerifier {
  async verify(token: string): Promise<AuthUser | null> {
    if (!token.startsWith(DEV_TOKEN_PREFIX)) return null;
    const parts = token.slice(DEV_TOKEN_PREFIX.length).split(":");
    if (parts.length < 2 || parts.length > 3) return null;
    const [uid, email, flag] = parts as [string, string, string | undefined];
    if (!/^[\w.-]{1,128}$/.test(uid)) return null;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
    if (flag !== undefined && flag !== "admin") return null;
    return { uid, email: email.toLowerCase(), admin: flag === "admin" };
  }
}
