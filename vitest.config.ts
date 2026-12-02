import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Integration suites self-skip unless DATABASE_URL (and TOKEN_HASH_PEPPER, for the
// OAuth suite) are present. Vite only exposes VITE_-prefixed vars, so load the local
// env files into process.env and hand the result to the test workers.
// `.env.local` last: it wins on conflict, matching Next.js precedence.
for (const file of [".env.development.local", ".env.local"]) {
  if (existsSync(file)) process.loadEnvFile(file);
}
const env = { ...process.env } as Record<string, string>;
// The plan-limit and billing suites exercise the cloud edition (ee/).
// Community-edition tests set OFFPRINT_EDITION themselves.
env.OFFPRINT_EDITION ??= "cloud";

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL(".", import.meta.url)),
    },
  },
  test: {
    include: ["lib/**/*.test.ts", "ee/**/*.test.ts"],
    env,
    // Integration suites share fixed table rows; parallel files deadlock on Neon.
    fileParallelism: false,
  },
});
