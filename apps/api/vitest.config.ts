import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    environment: "node",
    env: { NODE_ENV: "test" },
    globalSetup: ["test/pg/global-setup.ts"],
  },
});
