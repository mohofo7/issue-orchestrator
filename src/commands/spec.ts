import type { AgentRun } from "../agent/loop.js";
import { pickTools } from "../agent/tools.js";
import { formatFooter, SPEC_MARKER } from "../core/comments.js";
import { gatherRepoContext, makeIgnoreMatcher } from "../core/repo-context.js";
import { runStepAgent } from "../core/step-agent.js";
import { buildSpecPrompt, SPEC_SYSTEM_PROMPT } from "../prompts/spec.js";
import type { Command, CommandContext, Workspace } from "../plugins/types.js";

/** Stands in for the checkout when no tool reads the repository. Skills and MCP tools don't use it. */
const NO_CHECKOUT: Workspace = {
  get dir(): string {
    throw new Error("This run has no checkout.");
  },
  exec: () => Promise.reject(new Error("This run has no checkout.")),
  dispose: async () => undefined,
};

async function writeSpec(ctx: CommandContext, task: string): Promise<AgentRun> {
  const { event, config, github, sandbox, trace } = ctx;
  const tools = pickTools(ctx.tools, config.tools ?? []);
  let workspace = NO_CHECKOUT;
  if (tools.length) {
    const { cloneUrl, defaultBranch } = await github.getRepoInfo(event.repo);
    const token = await github.getToken();
    workspace = await trace.span("create_workspace", () =>
      sandbox.createWorkspace({ cloneUrl, token, ref: defaultBranch, noCommands: true }),
    );
  }
  try {
    return await runStepAgent(ctx, {
      system: SPEC_SYSTEM_PROMPT,
      task,
      tools,
      toolContext: {
        workspace,
        isIgnored: makeIgnoreMatcher(config.ignorePaths),
        allowedCommands: [],
        commandTimeoutMs: 0,
      },
    });
  } finally {
    await workspace.dispose();
  }
}

/** `ai:spec` label on an issue: read the issue and repo, post a spec comment. */
export const specCommand: Command = {
  name: "spec",

  matches(event, config) {
    return event.kind === "issue_labeled" && event.label === config.triggers.specLabel;
  },

  async run(ctx) {
    const { event, config, github, model, trace } = ctx;
    const started = Date.now();
    const issue = await trace.span("read_issue", () => github.getIssue(event.repo, event.issueNumber));
    const context = await trace.span("gather_context", () =>
      gatherRepoContext(github, event.repo, issue, config.ignorePaths),
    );

    const run = await writeSpec(ctx, buildSpecPrompt(issue, context, config.prompts.spec));
    const cutOff = run.stoppedBy === "max_output";
    if (cutOff && !run.summary) {
      throw new Error("The model used all of `maxOutputTokens` before it wrote the spec. Raise it, or lower `effort`.");
    }
    // Never post the note as a spec: `/approve` would build from it.
    if (run.stoppedBy !== "done" && !cutOff) throw new Error(`${run.summary} There is no spec yet.`);

    const footer = formatFooter({
      model,
      usage: run.usage,
      costUsd: run.costUsd,
      durationMs: Date.now() - started,
      traceUrl: trace.url,
    });
    const body = [
      SPEC_MARKER,
      "### 🧭 IssueOrchestrator spec",
      "",
      run.summary,
      ...(cutOff ? ["", "⚠️ This spec is cut off: the response hit `maxOutputTokens`."] : []),
      "",
      "---",
      `To build this, comment \`/approve\` or add the \`${config.triggers.buildLabel}\` label.`,
      "",
      footer,
    ].join("\n");
    await trace.span("post_comment", () => github.createComment(event.repo, event.issueNumber, body));
  },
};
