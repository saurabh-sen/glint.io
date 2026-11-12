import type { Config } from "./config";
import type { AuthVerifier } from "./adapters/auth";
import type { BlobSigner } from "./adapters/blob";
import type { Captcha } from "./adapters/captcha";
import type { LicenceSigner } from "./adapters/licence";
import type { Mailer } from "./adapters/mailer";
import type { Payments } from "./adapters/payments";
import type { Store } from "./adapters/store";
import type { Clock } from "./lib/time";
import { DevAuthVerifier } from "./adapters/auth";
import { DevBlobSigner } from "./adapters/blob";
import { DevCaptcha } from "./adapters/captcha";
import { Ed25519LicenceSigner } from "./adapters/licence";
import { ConsoleMailer } from "./adapters/mailer";
import { MemoryStore } from "./adapters/memory-store";
import { PostgresStore } from "./adapters/postgres-store";
import { DevPayments } from "./adapters/payments";

export type Deps = {
  config: Config;
  store: Store;
  mailer: Mailer;
  auth: AuthVerifier;
  captcha: Captcha;
  blob: BlobSigner;
  payments: Payments;
  licence: LicenceSigner;
  now: Clock;
};

/** Picks an implementation per adapter from config. Placeholders are the defaults. */
export function buildDeps(config: Config, overrides: Partial<Deps> = {}): Deps {
  const now = overrides.now ?? (() => new Date());
  return {
    config,
    now,
    store: overrides.store ?? (config.dbDriver === "postgres" ? new PostgresStore({ connectionString: config.databaseUrl! }) : new MemoryStore()),
    mailer: new ConsoleMailer(config.mailLog, now),
    auth: new DevAuthVerifier(),
    captcha: new DevCaptcha(),
    blob: new DevBlobSigner(config.apiUrl, config.blobSigningSecret, now),
    payments: new DevPayments(config.apiUrl),
    licence: new Ed25519LicenceSigner(config.licenceSigningKey),
    ...overrides,
  };
}
