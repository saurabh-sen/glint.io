import { Hono } from "hono";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import type { Deps } from "./deps";
import { errorBody, handleError } from "./lib/errors";
import type { AppEnv } from "./lib/http";
import { adminRoutes } from "./routes/admin";
import { desktopRoutes } from "./routes/desktop";
import { devRoutes } from "./routes/dev";
import { paymentsRoutes } from "./routes/payments";
import { publicRoutes } from "./routes/public";

export function createApp(deps: Deps) {
  const app = new Hono<AppEnv>();
  const { config } = deps;

  if (config.nodeEnv !== "test") app.use(logger());
  app.use(
    "/api/*",
    cors({
      origin: config.corsOrigins,
      allowHeaders: ["Authorization", "Content-Type"],
      allowMethods: ["GET", "POST", "OPTIONS"],
      maxAge: 600,
    }),
  );

  app.get("/health", async (c) => {
    await deps.store.ping();
    return c.json({ ok: true });
  });

  app.route("/api", publicRoutes(deps));
  app.route("/api", desktopRoutes(deps));
  app.route("/api", paymentsRoutes(deps));
  app.route("/api/admin", adminRoutes(deps));
  if (config.nodeEnv !== "production") app.route("/api/dev", devRoutes(deps));

  app.notFound((c) => c.json(errorBody("not_found", `No route for ${c.req.method} ${c.req.path}`), 404));
  app.onError(handleError);
  return app;
}
