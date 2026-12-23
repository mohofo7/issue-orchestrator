import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport, type Tool } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { z } from "zod";
import type { Logger } from "../core/logger.js";
import { sandboxEnv } from "../sandbox/local.js";
import { type AgentTool, ToolError } from "./tools.js";

/** An MCP server from the repo's config. Never put its headers or env in prompts, comments, traces or logs. */
export type McpServer = {
  name: string;
  /** The only tools the agent may call. */
  tools: string[];
} & (
  { url: string; headers: Record<string, string> } | { command: string; args: string[]; env: Record<string, string> }
);

const CONNECT_TIMEOUT_MS = 15_000;
/** Longer, because the command may download the server first (npx, uvx, docker). */
const START_TIMEOUT_MS = 180_000;
const CALL_TIMEOUT_MS = 60_000;
const MAX_RESULT_CHARS = 50_000;

interface Connection {
  client: Client;
  tools: Tool[];
  close(): Promise<void>;
}

/**
 * Starts a local server in an empty folder, with a clean env plus its own
 * credentials. Not in the checkout: a pull request could plant files there that
 * change what the command runs, such as `.npmrc` or `node_modules/.bin`.
 */
async function start(server: Extract<McpServer, { command: string }>, log: Logger): Promise<Connection> {
  const dir = await mkdtemp(join(tmpdir(), "issueorchestrator-mcp-"));
  const transport = new StdioClientTransport({
    command: server.command,
    args: server.args,
    env: sandboxEnv(dir, server.env),
    cwd: dir,
    stderr: "pipe",
  });
  let output = "";
  transport.stderr?.on("data", (chunk: Buffer) => (output = (output + chunk.toString("utf8")).slice(-4000)));
  const client = new Client({ name: "issueorchestrator", version: "1.0.0" });
  const close = async () => {
    await client.close().catch(() => undefined);
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  };
  log.info("starting MCP server", { server: server.name, credentials: Object.keys(server.env) });
  try {
    await client.connect(transport, { timeout: START_TIMEOUT_MS });
    const { tools } = await client.listTools(undefined, { timeout: CONNECT_TIMEOUT_MS });
    return { client, tools, close };
  } catch (error) {
    await close();
    for (const secret of Object.values(server.env)) output = output.replaceAll(secret, "***");
    log.warn("MCP server didn't start", { server: server.name, output });
    throw new Error(
      `Couldn't start MCP server "${server.name}": ${(error as Error).message}. Its output is in the workflow log.`,
      { cause: error },
    );
  }
}

async function connect(server: Extract<McpServer, { url: string }>): Promise<Connection> {
  const client = new Client({ name: "issueorchestrator", version: "1.0.0" });
  try {
    const transport = new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { headers: server.headers },
    });
    await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
    const { tools } = await client.listTools(undefined, { timeout: CONNECT_TIMEOUT_MS });
    return { client, tools, close: () => client.close() };
  } catch (error) {
    await client.close().catch(() => undefined);
    throw new Error(`Couldn't connect to MCP server "${server.name}": ${(error as Error).message}`, { cause: error });
  }
}

function toAgentTool(server: McpServer, client: Client, tool: Tool): AgentTool {
  return {
    // Model APIs allow only these characters in tool names, up to 64 of them.
    name: `mcp__${server.name}__${tool.name}`.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64),
    description: tool.description ?? tool.name,
    schema: z.record(z.string(), z.unknown()), // the server checks the input against its own schema
    inputSchema: tool.inputSchema as Record<string, unknown>,
    async run(input) {
      const result = await client.callTool(
        { name: tool.name, arguments: input as Record<string, unknown> },
        { timeout: CALL_TIMEOUT_MS },
      );
      const text = result.content
        .map((c) => (c.type === "text" ? c.text : `(${c.type} content isn't supported)`))
        .join("\n");
      const clipped = text.length > MAX_RESULT_CHARS ? `${text.slice(0, MAX_RESULT_CHARS)}\n…(truncated)` : text;
      if (result.isError) throw new ToolError(clipped || "The MCP tool failed.");
      return clipped || "(no output)";
    },
  };
}

/**
 * Connects to each server, starting local ones first, and wraps its allowed tools as agent tools. A server
 * that can't be reached fails the run before any tokens are spent, with an error
 * that names it. Call `close` when done.
 */
export async function openMcpTools(
  servers: McpServer[],
  log: Logger,
): Promise<{ tools: AgentTool[]; close(): Promise<void> }> {
  const connections: Connection[] = [];
  const close = async () => {
    await Promise.allSettled(connections.map((c) => c.close()));
  };
  const agentTools: AgentTool[] = [];
  try {
    for (const server of servers) {
      const connection = "command" in server ? await start(server, log) : await connect(server);
      connections.push(connection);
      const { client, tools } = connection;
      const missing = server.tools.filter((name) => !tools.some((t) => t.name === name));
      if (missing.length) log.warn("MCP server no longer offers allowed tools", { server: server.name, missing });
      agentTools.push(...tools.filter((t) => server.tools.includes(t.name)).map((t) => toAgentTool(server, client, t)));
    }
  } catch (error) {
    await close();
    throw error;
  }
  return { tools: agentTools, close };
}
