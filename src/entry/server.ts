/**
 * Server mode: a plain Node HTTP server that receives GitHub App webhooks.
 * Runs anywhere Node or Docker runs. Webhook signatures are verified by
 * @octokit/app before any handler sees the payload.
 */
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { App, createNodeMiddleware } from "@octokit/app";
import { appConfigFromEnv } from "../config/app-config.js";
import { toIssuePilotEvent } from "../core/events.js";
import { consoleLogger as log } from "../core/logger.js";
import { handleEvent } from "../core/orchestrator.js";
import { createGitHubClient } from "../github/client.js";
import { createRuntime } from "../runtime.js";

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
  const runtime = await createRuntime(appConfigFromEnv(), log);
  const app = new App({
    appId: requireEnv("GITHUB_APP_ID"),
    privateKey: readPrivateKey(requireEnv("GITHUB_PRIVATE_KEY")),
    webhooks: { secret: requireEnv("GITHUB_WEBHOOK_SECRET") },
  });

  app.webhooks.on(
    ["issues.labeled", "issue_comment.created", "pull_request_review_comment.created"],
    ({ octokit, name, payload }) => {
      const event = toIssuePilotEvent(name, payload);
      if (!event) return;
      // Answer GitHub right away and work in the background: webhooks time out after 10s.
      const getToken = async () => ((await octokit.auth({ type: "installation" })) as { token: string }).token;
      void handleEvent(runtime, createGitHubClient(octokit, getToken), event);
    },
  );
  app.webhooks.onError((error) => log.error("webhook error", { error: error.message }));

  const middleware = createNodeMiddleware(app);
  const port = Number(process.env.PORT ?? 3000);
  createServer(async (req, res) => {
    if (req.url === "/healthz") {
      res.writeHead(200, { "content-type": "text/plain" }).end("ok");
      return;
    }
    if (await middleware(req, res)) return;
    res.writeHead(404).end();
  }).listen(port, () => log.info("IssuePilot listening", { port, webhookPath: "/api/github/webhooks" }));
}

main().catch((error: unknown) => {
  log.error("failed to start", { error: error instanceof Error ? error.message : String(error) });
  process.exit(1);
});
