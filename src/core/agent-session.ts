import { modelSettings } from "../config/repo-config.js";
import { type AgentRun, runAgent } from "../agent/loop.js";
import { type McpServer, openMcpTools } from "../agent/mcp.js";
import { skillTools } from "../agent/skills.js";
import { formatExec, runAllowedCommand, type ToolContext } from "../agent/tools.js";
import type { CommandContext, Workspace } from "../plugins/types.js";
import { BUILD_SYSTEM_PROMPT } from "../prompts/build.js";
import { formatFooter } from "./comments.js";
import { checkoutNewBranch, commit, diffStat, push, remoteBranchExists, stageChanges } from "./git.js";
import { makeIgnoreMatcher } from "./repo-context.js";
import { loadSkills } from "./skills.js";

export interface SessionOptions {
  /** Branch to clone: the default branch for a new build, the PR branch for a fix. */
  cloneRef: string;
  /** Branch to push to. */
  branch: string;
  /** True when `branch` must not exist yet (new build); false to add commits to it (fix). */
  newBranch: boolean;
  task: string;
  commitTitle: string;
}

export interface SessionResult {
  run: AgentRun;
  /** Paths committed and pushed. Empty when the agent changed nothing. */
  changed: string[];
  /** Markdown lines with the result of each allowed command. */
  checks: string[];
  diffStat: string;
  footer: string;
}

export const STOP_NOTES: Record<AgentRun["stoppedBy"], string> = {
  done: "",
  max_iterations: "⚠️ The agent hit the iteration limit, so this change may be incomplete.",
  max_tokens: "⚠️ The agent hit the token limit, so this change may be incomplete.",
  max_cost: "⚠️ The agent hit the cost limit, so this change may be incomplete.",
  max_output: "⚠️ A model response hit `maxOutputTokens`, so this change may be incomplete.",
};

async function runChecks(toolContext: ToolContext, commands: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const command of commands) {
    const result = await runAllowedCommand(toolContext, command);
    out.push(`${result.exitCode === 0 && !result.timedOut ? "✅" : "❌"} \`${command}\``);
    out.push("<details><summary>Output</summary>\n\n```\n" + formatExec(command, result) + "\n```\n</details>");
  }
  return out;
}

/** The config's MCP servers with their auth headers from the workflow. */
function mcpServers({ config, mcpCredentials }: CommandContext): McpServer[] {
  const servers = Object.entries(config.mcpServers);
  if (servers.length && !mcpCredentials) {
    throw new Error(
      "`mcpServers` only works when IssueOrchestrator runs as a GitHub Action. Remove it from the config.",
    );
  }
  return servers.map(([name, { url, tools }]) => ({
    name,
    url,
    tools,
    headers: mcpCredentials?.[new URL(url).origin] ?? {},
  }));
}

/**
 * The shared core of build and fix: clone into a sandbox, let the agent work,
 * then stage, check, commit and push. The workspace is always cleaned up.
 */
export async function runAgentSession(ctx: CommandContext, options: SessionOptions): Promise<SessionResult> {
  const { event, config, github, llm, model, sandbox, tools, trace } = ctx;
  const started = Date.now();
  const info = await github.getRepoInfo(event.repo);
  if (options.branch === info.defaultBranch) throw new Error("Refusing to push to the default branch.");

  const skills = await trace.span("load_skills", () =>
    loadSkills(github, event.repo, info.defaultBranch, config.skills),
  );
  const servers = mcpServers(ctx);
  const token = await github.getToken();
  const workspace: Workspace = await trace.span("create_workspace", () =>
    sandbox.createWorkspace({ cloneUrl: info.cloneUrl, token, ref: options.cloneRef }),
  );
  let mcp: Awaited<ReturnType<typeof openMcpTools>> | undefined;
  try {
    if (options.newBranch) {
      if (await remoteBranchExists(workspace, options.branch, token)) {
        throw new Error(
          `Branch \`${options.branch}\` already exists. Comment \`/fix\` on its PR to change it, or delete the branch to start over.`,
        );
      }
      await checkoutNewBranch(workspace, options.branch);
    }

    const isIgnored = makeIgnoreMatcher(config.ignorePaths);
    const toolContext: ToolContext = {
      workspace,
      isIgnored,
      allowedCommands: config.allowedCommands,
      commandTimeoutMs: config.commandTimeoutSeconds * 1000,
    };
    if (servers.length) mcp = await trace.span("connect_mcp_servers", () => openMcpTools(servers, ctx.log));
    const run = await runAgent({
      llm,
      model,
      settings: { ...modelSettings(config), cache: config.cache },
      system: BUILD_SYSTEM_PROMPT,
      task: options.task,
      tools: [...tools, ...skillTools(skills), ...(mcp?.tools ?? [])],
      toolContext,
      limits: { maxIterations: config.maxIterations, maxTokens: config.maxTokensPerRun, maxCostUsd: config.maxCostUsd },
      trace,
    });

    const changed = await trace.span("stage_changes", () => stageChanges(workspace, isIgnored));
    let checks: string[] = [];
    let stat = "";
    if (changed.length > 0) {
      checks = await trace.span("run_checks", () => runChecks(toolContext, config.allowedCommands));
      stat = await diffStat(workspace);
      await trace.span("commit_and_push", async () => {
        await commit(workspace, `${options.commitTitle}\n\n${run.summary}`.slice(0, 4000));
        await push(workspace, options.branch, token);
      });
    }

    const footer = formatFooter({
      model,
      usage: run.usage,
      costUsd: run.costUsd,
      durationMs: Date.now() - started,
      traceUrl: trace.url,
    });
    return { run, changed, checks, diffStat: stat, footer };
  } finally {
    await mcp?.close();
    await workspace.dispose();
  }
}

export const NO_CHECKS_NOTE =
  "No allowed commands are configured, so nothing was run. Add `allowedCommands` to `.github/issueorchestrator.yml`.";
