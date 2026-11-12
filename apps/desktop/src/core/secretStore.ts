import type { ByokProvider } from "@glint/shared";

/**
 * Secret storage for BYOK keys. Implementations must never log values.
 * Placeholder: a 0600 JSON file in the app data dir (Rust `secret_*` commands).
 * TODO(keychain): macOS Keychain implementation behind the same interface.
 */
export interface SecretStore {
  get(account: string): Promise<string | null>;
  set(account: string, value: string): Promise<void>;
  delete(account: string): Promise<void>;
}

export const byokAccount = (p: ByokProvider) => `byok.${p}`;

export class MemorySecretStore implements SecretStore {
  private m = new Map<string, string>();
  async get(a: string) {
    return this.m.get(a) ?? null;
  }
  async set(a: string, v: string) {
    this.m.set(a, v);
  }
  async delete(a: string) {
    this.m.delete(a);
  }
}

/** Show only the last 4 characters. */
export const maskKey = (k: string) => (k.length <= 8 ? "••••" : `••••${k.slice(-4)}`);

/** Light sanity check per vendor (no network validation in Beta). */
export function looksLikeKey(provider: ByokProvider, key: string): boolean {
  const k = key.trim();
  if (k.length < 20 || /\s/.test(k)) return false;
  if (provider === "anthropic") return k.startsWith("sk-ant-");
  if (provider === "openai") return k.startsWith("sk-");
  return true;
}
