import { randomBytes } from "node:crypto";
import { z } from "zod";
import { LICENCE_TOKEN_TTL_DAYS } from "@glint/shared";

const bool = z
  .enum(["1", "0", "true", "false", ""])
  .transform((v) => v === "1" || v === "true")
  .optional();

const Env = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().default(8787),
  WEB_ORIGIN: z.url().default("http://localhost:3000"),
  API_URL: z.url().optional(),
  DB_DRIVER: z.enum(["memory", "postgres"]).default("memory"),
  DATABASE_URL: z.string().optional(),
  SEED: bool,
  AUTH_DRIVER: z.enum(["dev"]).default("dev"),
  MAIL_DRIVER: z.enum(["console"]).default("console"),
  MAIL_LOG: bool,
  CAPTCHA_DRIVER: z.enum(["dev"]).default("dev"),
  BLOB_DRIVER: z.enum(["dev"]).default("dev"),
  BLOB_SIGNING_SECRET: z.string().min(16).optional(),
  BLOB_URL_TTL_SECONDS: z.coerce.number().int().min(10).default(900),
  PAYMENTS_DRIVER: z.enum(["dev"]).default("dev"),
  PRICE_MINOR: z.coerce.number().int().min(0).default(900),
  PRICE_CURRENCY: z.string().default("USD"),
  TOKEN_SECRET: z.string().min(16).optional(),
  LICENCE_SIGNING_KEY: z.string().optional(),
  LICENCE_TOKEN_TTL_DAYS: z.coerce.number().int().min(1).default(LICENCE_TOKEN_TTL_DAYS),
  APP_LATEST_VERSION: z.string().default("0.1.0"),
  WAITLIST_RATE_LIMIT: z.coerce.number().int().min(0).default(5),
});

export type Config = {
  nodeEnv: "development" | "production" | "test";
  port: number;
  webOrigin: string;
  apiUrl: string;
  corsOrigins: string[];
  dbDriver: "memory" | "postgres";
  databaseUrl: string | undefined;
  seed: boolean;
  authDriver: "dev";
  mailDriver: "console";
  mailLog: boolean;
  captchaDriver: "dev";
  blobDriver: "dev";
  blobSigningSecret: string;
  blobUrlTtlSeconds: number;
  paymentsDriver: "dev";
  priceMinor: number;
  priceCurrency: string;
  tokenSecret: string;
  licenceSigningKey: string | undefined;
  licenceTtlDays: number;
  appLatestVersion: string;
  /** Max POST /api/waitlist per IP per hour; 0 disables. Disabled when NODE_ENV=test. */
  waitlistRateLimit: number;
};

export const TAURI_ORIGINS = ["tauri://localhost", "http://tauri.localhost", "http://localhost:1420"];

export function loadConfig(source: Record<string, string | undefined> = process.env, overrides: Partial<Config> = {}): Config {
  // Empty values (e.g. `TOKEN_SECRET=` copied from .env.example) mean "use the default".
  const e = Env.parse(Object.fromEntries(Object.entries(source).filter(([, v]) => v !== undefined && v !== "")));
  const apiUrl = (e.API_URL ?? `http://localhost:${e.PORT}`).replace(/\/$/, "");
  const webOrigin = e.WEB_ORIGIN.replace(/\/$/, "");
  const config: Config = {
    nodeEnv: e.NODE_ENV,
    port: e.PORT,
    webOrigin,
    apiUrl,
    corsOrigins: [webOrigin, ...TAURI_ORIGINS],
    dbDriver: e.DB_DRIVER,
    databaseUrl: e.DATABASE_URL,
    // Demo data only goes into the throwaway memory store unless SEED=1 is set explicitly.
    seed: e.SEED ?? (e.NODE_ENV === "development" && e.DB_DRIVER === "memory"),
    authDriver: e.AUTH_DRIVER,
    mailDriver: e.MAIL_DRIVER,
    mailLog: e.MAIL_LOG ?? e.NODE_ENV !== "test",
    captchaDriver: e.CAPTCHA_DRIVER,
    blobDriver: e.BLOB_DRIVER,
    blobSigningSecret: e.BLOB_SIGNING_SECRET ?? randomBytes(32).toString("hex"),
    blobUrlTtlSeconds: e.BLOB_URL_TTL_SECONDS,
    paymentsDriver: e.PAYMENTS_DRIVER,
    priceMinor: e.PRICE_MINOR,
    priceCurrency: e.PRICE_CURRENCY,
    tokenSecret: e.TOKEN_SECRET ?? randomBytes(32).toString("hex"),
    licenceSigningKey: e.LICENCE_SIGNING_KEY || undefined,
    licenceTtlDays: e.LICENCE_TOKEN_TTL_DAYS,
    appLatestVersion: e.APP_LATEST_VERSION,
    waitlistRateLimit: e.NODE_ENV === "test" ? 0 : e.WAITLIST_RATE_LIMIT,
    ...overrides,
  };
  if (!overrides.corsOrigins) config.corsOrigins = [config.webOrigin, ...TAURI_ORIGINS];
  if (config.dbDriver === "postgres" && !config.databaseUrl) {
    throw new Error("DB_DRIVER=postgres needs DATABASE_URL.");
  }
  if (config.nodeEnv === "production" && config.authDriver === "dev") {
    throw new Error("AUTH_DRIVER=dev is not allowed when NODE_ENV=production (anyone could act as admin).");
  }
  return config;
}
