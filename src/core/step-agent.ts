import { type AgentRun, runAgent } from "../agent/loop.js";
import { type McpServer, openMcpTools } from "../agent/mcp.js";
import { skillTools } from "../agent/skills.js";
import type { AgentTool, ToolContext } from "../agent/tools.js";
import { commandKey } from "../config/mcp-credentials.js";
import { modelSettings } from "../config/repo-config.js";
import type { CommandContext } from "../plugins/types.js";
import { loadSkills } from "./skills.js";

/** The config's MCP servers with their credentials from the workflow. */
function mcpServers({ config, mcpCredentials }: CommandContext): McpServer[] {
  const servers = Object.entries(config.mcpServers);
  if (servers.length && !mcpCredentials) {
    throw new Error(
      "`mcpServers` only works when IssueOrchestrator runs as a GitHub Action. Remove it from the config.",
    );
  }
  return servers.map(([name, { url, command, args = [], tools }]) =>
    command
      ? { name, tools, command, args, env: mcpCredentials?.[commandKey([command, ...args].join(" "))] ?? {} }
      : { name, tools, url: url!, headers: mcpCredentials?.[new URL(url!).origin] ?? {} },
  );
}

/** Runs a step's agent with the given tools, plus the skills and MCP servers its settings allow. */
export async function runStepAgent(
  ctx: CommandContext,
  options: {
    system: string;
    task: string;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    tools: AgentTool<any>[];
    toolContext: ToolContext;
  },
): Promise<AgentRun> {
  const { event, config, github, llm, model, trace } = ctx;
  const servers = mcpServers(ctx);
  // Always the default branch, so a pull request can't bring its own skills.
  const { defaultBranch } = await github.getRepoInfo(event.repo);
  const skills = await trace.span("load_skills", () => loadSkills(github, event.repo, defaultBranch, config.skills));
  const mcp = servers.length
    ? await trace.span("connect_mcp_servers", () => openMcpTools(servers, ctx.log))
    : undefined;
  try {
    const tools = [...options.tools, ...skillTools(skills), ...(mcp?.tools ?? [])];
    return await runAgent({
      llm,
      model,
      // Without tools there is only one call, so a cache would cost extra and never be read.
      settings: { ...modelSettings(config), ...(tools.length ? { cache: config.cache } : {}) },
      system: options.system,
      task: options.task,
      tools,
      toolContext: options.toolContext,
      limits: { maxIterations: config.maxIterations, maxTokens: config.maxTokensPerRun, maxCostUsd: config.maxCostUsd },
      trace,
    });
  } finally {
    await mcp?.close();
  }
}
