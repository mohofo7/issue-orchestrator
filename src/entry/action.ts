/**
 * Action mode: runs once per workflow event on GitHub's own runners. No server
 * needed. Comments are posted as github-actions[bot] using the workflow token.
 */
import { readFileSync } from "node:fs";
import * as core from "@actions/core";
import { Octokit } from "@octokit/core";
import { appConfigSchema, splitList } from "../config/app-config.js";
import { parseMcpCredentials } from "../config/mcp-credentials.js";
import { toIssueOrchestratorEvent } from "../core/events.js";
import type { Logger } from "../core/logger.js";
import { handleEvent } from "../core/orchestrator.js";
import { createGitHubClient } from "../github/client.js";
import { createRuntime } from "../runtime.js";

const input = (name: string) => core.getInput(name) || undefined;

const actionsLogger: Logger = {
  info: (message, data) => core.info(data ? `${message} ${JSON.stringify(data)}` : message),
  warn: (message, data) => core.warning(data ? `${message} ${JSON.stringify(data)}` : message),
  error: (message, data) => core.error(data ? `${message} ${JSON.stringify(data)}` : message),
};

async function main(): Promise<void> {
  const apiKey = input("api-key");
  const apiKeys = { anthropic: input("anthropic-api-key"), openai: input("openai-api-key") };
  for (const key of [apiKey, ...Object.values(apiKeys)]) if (key) core.setSecret(key);
  // The Langfuse tracer reads the standard LANGFUSE_* env vars.
  for (const [name, env] of [
    ["langfuse-public-key", "LANGFUSE_PUBLIC_KEY"],
    ["langfuse-secret-key", "LANGFUSE_SECRET_KEY"],
    ["langfuse-base-url", "LANGFUSE_BASE_URL"],
  ] as const) {
    const value = input(name);
    if (value) process.env[env] = value;
  }
  if (process.env.LANGFUSE_SECRET_KEY) core.setSecret(process.env.LANGFUSE_SECRET_KEY);

  const config = appConfigSchema.parse({
    provider: input("provider"),
    apiKey,
    apiKeys,
    baseUrl: input("base-url"),
    model: input("model"),
    tracer: input("tracer"),
    sandbox: input("sandbox"),
    sandboxImage: input("sandbox-image"),
    plugins: splitList(input("plugins")),
    commandEnv: splitList(input("command-env")),
  });

  const eventName = process.env.GITHUB_EVENT_NAME ?? "";
  const eventPath = process.env.GITHUB_EVENT_PATH;
  const payload: unknown = eventPath ? JSON.parse(readFileSync(eventPath, "utf8")) : {};
  const event = toIssueOrchestratorEvent(eventName, payload);
  if (!event) {
    core.info(`Nothing to do for "${eventName}" events.`);
    return;
  }

  const mcpCredentials = parseMcpCredentials(input("mcp-credentials") ?? "");
  for (const value of Object.values(mcpCredentials).flatMap((headers) => Object.values(headers))) core.setSecret(value);
  const runtime = { ...(await createRuntime(config, actionsLogger)), mcpCredentials };
  const token = core.getInput("github-token", { required: true });
  const octokit = new Octokit({ auth: token });
  await handleEvent(
    runtime,
    createGitHubClient(octokit, async () => token),
    event,
  );
}

main()
  .catch((error: unknown) => core.setFailed(error instanceof Error ? error.message : String(error)))
  // A process left behind by an MCP server could keep the job open until its timeout.
  .finally(() => process.exit());
