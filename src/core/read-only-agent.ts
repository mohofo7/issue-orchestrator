import type { AgentRun } from "../agent/loop.js";
import { type AgentTool, pickTools } from "../agent/tools.js";
import type { CommandContext, Workspace } from "../plugins/types.js";
import { makeIgnoreMatcher } from "./repo-context.js";
import { runStepAgent } from "./step-agent.js";

/** Stands in for the checkout when no tool reads the repository. Skills and MCP tools don't use it. */
const NO_CHECKOUT: Workspace = {
  get dir(): string {
    throw new Error("This run has no checkout.");
  },
  exec: () => Promise.reject(new Error("This run has no checkout.")),
  dispose: async () => undefined,
};

/** Runs a step that reads the default branch but never changes it. Clones only when the step's settings list tools. */
export async function runReadOnlyAgent(
  ctx: CommandContext,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  options: { system: string; task: string; extraTools?: AgentTool<any>[] },
): Promise<AgentRun> {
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
      system: options.system,
      task: options.task,
      tools: [...tools, ...(options.extraTools ?? [])],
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
