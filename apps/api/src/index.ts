import { serve } from "@hono/node-server";
import { createApp } from "./app";
import { loadConfig } from "./config";
import { buildDeps } from "./deps";
import { seed } from "./seed";

const config = loadConfig();
const deps = buildDeps(config);
if (config.seed) await seed(deps.store, deps.now());
const app = createApp(deps);

await deps.store.ping();
const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(`api listening on http://localhost:${info.port} (db=${config.dbDriver}, seed=${config.seed}, env=${config.nodeEnv})`);
  if (!config.licenceSigningKey) console.log(`dev licence public key (regenerated each start): ${deps.licence.publicKeyBase64}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    server.close();
    void deps.store.close?.().finally(() => process.exit(0));
  });
}
