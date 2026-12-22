/**
 * Server mode: a plain Node HTTP server that receives GitHub App webhooks.
 * Runs anywhere Node or Docker runs.
 */
import { readFileSync } from "node:fs";
import { appConfigFromEnv } from "../config/app-config.js";
import { consoleLogger as log } from "../core/logger.js";
import { dashboardConfigFromEnv } from "../dashboard/config.js";
import { createRuntime } from "../runtime.js";
import { createIssueOrchestratorServer, WEBHOOK_PATH } from "../server.js";

function requireEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required env var ${name}. See .env.example.`);
  return value;
}

/** GITHUB_PRIVATE_KEY may be the PEM itself (with \n escapes) or a path to the .pem file. */
function readPrivateKey(value: string): string {
  if (value.includes("-----BEGIN")) return value.replaceAll("\\n", "\n");
  return readFileSync(value, "utf8");
}

async function main(): Promise<void> {
  const dashboard = dashboardConfigFromEnv();
  const settings = dashboard ? { databaseUrl: dashboard.databaseUrl, secret: dashboard.secret } : undefined;
  const runtime = await createRuntime({ ...appConfigFromEnv(), settings }, log);
  const server = createIssueOrchestratorServer(runtime, {
    appId: requireEnv("GITHUB_APP_ID"),
    privateKey: readPrivateKey(requireEnv("GITHUB_PRIVATE_KEY")),
    webhookSecret: requireEnv("GITHUB_WEBHOOK_SECRET"),
    apiBaseUrl: process.env.GITHUB_API_URL?.trim() || undefined,
    dashboard: dashboard ?? undefined,
  });
  const port = Number(process.env.PORT ?? 3000);
  server.listen(port, () =>
    log.info("IssueOrchestrator listening", { port, webhookPath: WEBHOOK_PATH, dashboard: Boolean(dashboard) }),
  );
}

main().catch((error: unknown) => {
  log.error("failed to start", { error: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
