import { defineConfig } from "vitest/config";

export default defineConfig({
  // As in the build of the plugin (see src/platform.ts)
  test: { environment: "node", include: ["plugin/**/*.test.ts"], env: { MODE: "backglance" } },
});
