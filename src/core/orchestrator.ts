import {
  configForStep,
  defaultRepoConfig,
  OLD_REPO_CONFIG_PATH,
  parseRepoConfig,
  REPO_CONFIG_PATH,
  type StepConfig,
} from "../config/repo-config.js";
import type { McpCredentials } from "../config/mcp-credentials.js";
import type { GitHubClient } from "../github/client.js";
import type { AgentTool } from "../agent/tools.js";
import type { Command, CommandContext, LlmProvider, Sandbox, Tracer } from "../plugins/types.js";
import { formatError } from "./comments.js";
import type { IssueOrchestratorEvent } from "./events.js";
import type { Logger } from "./logger.js";

export interface Runtime {
  commands: Command[];
  llm: LlmProvider;
  defaultModel: string;
  /** The provider a repo picks by name, with the operator's key for it. Throws when it isn't set up. */
  selectProvider?(name: string): { llm: LlmProvider; defaultModel?: string };
  tracer: Tracer;
  sandbox: Sandbox;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools: AgentTool<any>[];
  /** Set in Action mode, which turns MCP servers on. A shared server must not connect to addresses that repos choose. */
  mcpCredentials?: McpCredentials;
  /** Extra environment variables for allowed commands, chosen by the operator. */
  commandEnv?: Record<string, string>;
  log: Logger;
}

/** Only people who can push to the repo may trigger IssueOrchestrator. */
export async function canTrigger(github: GitHubClient, event: IssueOrchestratorEvent): Promise<boolean> {
  if (event.actor.isBot) return false;
  const permission = await github.getPermission(event.repo, event.actor.login);
  return permission === "admin" || permission === "write";
}

function chooseModel(runtime: Runtime, config: StepConfig): { llm: LlmProvider; model: string } {
  if (config.provider && !runtime.selectProvider) throw new Error("This server doesn't let repos pick a provider.");
  const { llm, defaultModel } = config.provider ? runtime.selectProvider!(config.provider) : runtime;
  const model = config.model ?? defaultModel;
  if (!model) throw new Error(`Set a \`model\` for provider "${config.provider}" in \`${REPO_CONFIG_PATH}\`.`);
  return { llm, model };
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
    // If it's invalid, match with defaults so we can tell the user about it.
    const configText = await github.getFile(event.repo, REPO_CONFIG_PATH);
    // Ignoring a config in the old place would silently drop its limits and ignored paths.
    const oldText = configText === null ? await github.getFile(event.repo, OLD_REPO_CONFIG_PATH) : null;
    const parsed = parseRepoConfig(configText ?? oldText);
    const repoConfig = parsed.ok ? parsed.config : defaultRepoConfig;
    const command = runtime.commands.find((c) => c.matches(event, repoConfig));
    if (!command) return;

    if (!(await canTrigger(github, event))) {
      log.info("ignored event from user without write access", { ...where, actor: event.actor.login });
      return;
    }

    if (oldText !== null) {
      const moved = new Error(
        `The settings file has moved. Rename \`${OLD_REPO_CONFIG_PATH}\` to \`${REPO_CONFIG_PATH}\`.`,
      );
      await github.createComment(event.repo, event.issueNumber, formatError(`read \`${REPO_CONFIG_PATH}\``, moved));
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

    const config = configForStep(repoConfig, command.name);
    let chosen: ReturnType<typeof chooseModel>;
    try {
      chosen = chooseModel(runtime, config);
    } catch (error) {
      await github.createComment(event.repo, event.issueNumber, formatError(`start \`${command.name}\``, error));
      return;
    }
    const { llm, model } = chosen;
    const trace = await runtime.tracer.startTrace(`issueorchestrator.${command.name}`, {
      ...where,
      provider: llm.name,
      model,
    });
    log.info("running command", { ...where, command: command.name, provider: llm.name, model });
    const context = (config: StepConfig, chosen: { llm: LlmProvider; model: string }): CommandContext => ({
      event,
      config,
      github,
      ...chosen,
      sandbox: runtime.sandbox,
      tools: runtime.tools,
      mcpCredentials: runtime.mcpCredentials,
      commandEnv: runtime.commandEnv,
      trace,
      log,
      forStep(step) {
        const stepConfig = configForStep(repoConfig, step);
        return context(stepConfig, chooseModel(runtime, stepConfig));
      },
    });
    let next: IssueOrchestratorEvent | void;
    try {
      next = await command.run(context(config, chosen));
      await trace.end({ output: "ok" });
    } catch (error) {
      await trace.end({ error });
      log.error("command failed", { ...where, command: command.name, error: String(error) });
      await github.createComment(
        event.repo,
        event.issueNumber,
        formatError(`finish \`${command.name}\``, error, trace.url),
      );
      return;
    }
    if (next) await handleEvent(runtime, github, next);
  } catch (error) {
    log.error("event handling failed", { ...where, error: String(error) });
  }
}
