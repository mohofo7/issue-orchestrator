import { mergeRepoConfig, parseRepoConfig, REPO_CONFIG_PATH } from "../config/repo-config.js";
import type { GitHubClient } from "../github/client.js";
import type { AgentTool } from "../agent/tools.js";
import type { Settings } from "../settings/settings.js";
import type { Command, LlmProvider, Sandbox, Tracer } from "../plugins/types.js";
import { formatError } from "./comments.js";
import type { IssueOrchestratorEvent } from "./events.js";
import type { Logger } from "./logger.js";

export interface Runtime {
  commands: Command[];
  llm: LlmProvider;
  defaultModel: string;
  tracer: Tracer;
  sandbox: Sandbox;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools: AgentTool<any>[];
  /** Dashboard settings. Not set in Action mode or when the dashboard is off. */
  settings?: Settings;
  log: Logger;
}

/** Only people who can push to the repo may trigger IssueOrchestrator. */
export async function canTrigger(github: GitHubClient, event: IssueOrchestratorEvent): Promise<boolean> {
  if (event.actor.isBot) return false;
  const permission = await github.getPermission(event.repo, event.actor.login);
  return permission === "admin" || permission === "write";
}

/** Routes one event to the command that handles it. Never throws. */
export async function handleEvent(
  runtime: Runtime,
  github: GitHubClient,
  event: IssueOrchestratorEvent,
): Promise<void> {
  const { log } = runtime;
  const where = { repo: `${event.repo.owner}/${event.repo.repo}`, issue: event.issueNumber, kind: event.kind };

  try {
    // The repo config decides which labels and commands trigger what.
    // If it's invalid, match without it so we can tell the user about it.
    const configText = await github.getFile(event.repo, REPO_CONFIG_PATH);
    const settings = event.repo.id === undefined ? undefined : await runtime.settings?.forRepo(event.repo.id);
    const parsed = parseRepoConfig(configText, settings?.config);
    const config = parsed.ok ? parsed.config : mergeRepoConfig(settings?.config ?? []);
    const command = runtime.commands.find((c) => c.matches(event, config));
    if (!command) return;

    if (!(await canTrigger(github, event))) {
      log.info("ignored event from user without write access", { ...where, actor: event.actor.login });
      return;
    }

    if (!parsed.ok) {
      await github.createComment(
        event.repo,
        event.issueNumber,
        formatError(`read \`${REPO_CONFIG_PATH}\``, new Error(parsed.error)),
      );
      return;
    }

    const model = config.model ?? runtime.defaultModel;
    const trace = await runtime.tracer.startTrace(`issueorchestrator.${command.name}`, { ...where, model });
    log.info("running command", { ...where, command: command.name, model });
    try {
      await command.run({
        event,
        config,
        github,
        llm: runtime.llm,
        model,
        sandbox: runtime.sandbox,
        tools: runtime.tools,
        skills: settings?.skills ?? [],
        mcpServers: settings?.mcpServers ?? [],
        trace,
        log,
      });
      await trace.end({ output: "ok" });
    } catch (error) {
      await trace.end({ error });
      log.error("command failed", { ...where, command: command.name, error: String(error) });
      await github.createComment(
        event.repo,
        event.issueNumber,
        formatError(`finish \`${command.name}\``, error, trace.url),
      );
    }
  } catch (error) {
    log.error("event handling failed", { ...where, error: String(error) });
  }
}
