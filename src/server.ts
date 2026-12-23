import { createServer, type Server } from "node:http";
import { App } from "@octokit/app";
import { Octokit } from "@octokit/core";
import { createNodeMiddleware } from "@octokit/webhooks";
import { toIssueOrchestratorEvent } from "./core/events.js";
import { handleEvent, type Runtime } from "./core/orchestrator.js";
import { createGitHubClient } from "./github/client.js";

export const WEBHOOK_PATH = "/api/github/webhooks";

export interface ServerOptions {
  appId: string;
  privateKey: string;
  webhookSecret: string;
  /** REST API base URL, for GitHub Enterprise Server. Defaults to https://api.github.com. */
  apiBaseUrl?: string;
}

/**
 * The webhook server: GET /healthz, and POST /api/github/webhooks for GitHub App
 * events. @octokit/webhooks checks each delivery's signature before any handler runs.
 */
export function createIssueOrchestratorServer(runtime: Runtime, options: ServerOptions): Server {
  const app = new App({
    appId: options.appId,
    privateKey: options.privateKey,
    webhooks: { secret: options.webhookSecret },
    ...(options.apiBaseUrl ? { Octokit: Octokit.defaults({ baseUrl: options.apiBaseUrl }) } : {}),
  });

  app.webhooks.on(
    ["issues.labeled", "issue_comment.created", "pull_request_review_comment.created", "pull_request.opened"],
    ({ octokit, name, payload }) => {
      const event = toIssueOrchestratorEvent(name, payload);
      if (!event) return;
      const getToken = async () => ((await octokit.auth({ type: "installation" })) as { token: string }).token;
      // Answer GitHub right away and work in the background: webhooks time out after 10s.
      void handleEvent(runtime, createGitHubClient(octokit, getToken), event);
    },
  );
  app.webhooks.onError((error) => runtime.log.error("webhook error", { error: error.message }));

  const middleware = createNodeMiddleware(app.webhooks, { path: WEBHOOK_PATH });
  return createServer(async (req, res) => {
    if (req.method === "GET" && req.url === "/healthz") {
      res.writeHead(200, { "content-type": "text/plain" }).end("ok");
      return;
    }
    if (await middleware(req, res)) return;
    res.writeHead(404).end();
  });
}
