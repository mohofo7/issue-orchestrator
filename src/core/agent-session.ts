import type { AgentRun } from "../agent/loop.js";
import { formatExec, pickTools, runRepoCommand, type ToolContext } from "../agent/tools.js";
import type { StepConfig } from "../config/repo-config.js";
import type { CommandContext, Workspace } from "../plugins/types.js";
import { BUILD_SYSTEM_PROMPT } from "../prompts/build.js";
import { formatFooter } from "./comments.js";
import { checkoutNewBranch, commit, diffStat, push, remoteBranchExists, stageChanges } from "./git.js";
import { makeIgnoreMatcher } from "./repo-context.js";
import { runStepAgent } from "./step-agent.js";

export interface SessionOptions {
  /** Branch to clone: the default branch for a new build, the PR branch for a fix. */
  cloneRef: string;
  /** Branch to push to. */
  branch: string;
  /** True when `branch` must not exist yet (new build); false to add commits to it (fix). */
  newBranch: boolean;
  task: string;
  commitTitle: string;
  /** Last line of the commit message, for later runs to read. */
  commitTrailer?: (run: AgentRun) => string;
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

/** The commands the agent itself can run. They also run as checks after its work, whatever its tools are. */
export const runnableCommands = ({ tools, allowedCommands }: StepConfig): string[] =>
  !tools || tools.includes("run_command") ? allowedCommands : [];

async function runChecks(toolContext: ToolContext, commands: string[]): Promise<string[]> {
  const out: string[] = [];
  for (const command of commands) {
    const result = await runRepoCommand(toolContext, command);
    out.push(`${result.exitCode === 0 && !result.timedOut ? "✅" : "❌"} \`${command}\``);
    out.push("<details><summary>Output</summary>\n\n```\n" + formatExec(command, result) + "\n```\n</details>");
  }
  return out;
}

/**
 * The shared core of build and fix: clone into a sandbox, let the agent work,
 * then stage, check, commit and push. The workspace is always cleaned up.
 */
export async function runAgentSession(ctx: CommandContext, options: SessionOptions): Promise<SessionResult> {
  const { event, config, github, model, sandbox, trace } = ctx;
  const started = Date.now();
  const info = await github.getRepoInfo(event.repo);
  if (options.branch === info.defaultBranch) throw new Error("Refusing to push to the default branch.");

  const tools = pickTools(ctx.tools, config.tools);
  const token = await github.getToken();
  const workspace: Workspace = await trace.span("create_workspace", () =>
    sandbox.createWorkspace({
      cloneUrl: info.cloneUrl,
      token,
      ref: options.cloneRef,
      noCommands: config.setupCommands.length + config.allowedCommands.length === 0,
    }),
  );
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
      commandEnv: ctx.commandEnv,
    };
    for (const command of config.setupCommands) {
      const result = await trace.span("setup", () => runRepoCommand(toolContext, command, "setup"), { command });
      if (result.exitCode !== 0) throw new Error(`A setup command failed.\n${formatExec(command, result, 800)}`);
    }
    const run = await runStepAgent(ctx, { system: BUILD_SYSTEM_PROMPT, task: options.task, tools, toolContext });

    const changed = await trace.span("stage_changes", () => stageChanges(workspace, isIgnored));
    let checks: string[] = [];
    let stat = "";
    if (changed.length > 0) {
      checks = await trace.span("run_checks", () => runChecks(toolContext, config.allowedCommands));
      stat = await diffStat(workspace);
      await trace.span("commit_and_push", async () => {
        const message = `${options.commitTitle}\n\n${run.summary}`.slice(0, 4000);
        const trailer = options.commitTrailer?.(run);
        await commit(workspace, trailer ? `${message}\n\n${trailer}` : message);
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
    await workspace.dispose();
  }
}

export const NO_CHECKS_NOTE =
  "No allowed commands are configured, so nothing was run. Add `allowedCommands` to `.orchestrator/config.yml`.";
