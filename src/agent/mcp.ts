import { Client, StreamableHTTPClientTransport, type Tool } from "@modelcontextprotocol/client";
import { z } from "zod";
import type { Logger } from "../core/logger.js";
import { type AgentTool, ToolError } from "./tools.js";

/** A remote MCP server the operator has allowed for a repo. */
export interface McpServer {
  name: string;
  url: string;
  /** The only tools the agent may call. */
  tools: string[];
  /** Auth headers. A function, so credentials are decrypted only when connecting. */
  headers(): Record<string, string>;
}

const CONNECT_TIMEOUT_MS = 15_000;
const CALL_TIMEOUT_MS = 60_000;
const MAX_RESULT_CHARS = 50_000;

async function connect(server: McpServer): Promise<{ client: Client; tools: Tool[] }> {
  const client = new Client({ name: "issueorchestrator", version: "1.0.0" });
  try {
    const transport = new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { headers: server.headers() },
    });
    await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
    const { tools } = await client.listTools(undefined, { timeout: CONNECT_TIMEOUT_MS });
    return { client, tools };
  } catch (error) {
    await client.close().catch(() => undefined);
    throw new Error(`Couldn't connect to MCP server "${server.name}": ${(error as Error).message}`, { cause: error });
  }
}

/** Every tool a server offers, for choosing which ones to allow. */
export async function listMcpTools(server: McpServer): Promise<{ name: string; description: string }[]> {
  const { client, tools } = await connect(server);
  await client.close();
  return tools.map((t) => ({ name: t.name, description: t.description ?? "" }));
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
 * Connects to each server and wraps its allowed tools as agent tools. A server
 * that can't be reached fails the run before any tokens are spent, with an error
 * that names it. Call `close` when done.
 */
export async function openMcpTools(
  servers: McpServer[],
  log: Logger,
): Promise<{ tools: AgentTool[]; close(): Promise<void> }> {
  const clients: Client[] = [];
  const close = async () => {
    await Promise.allSettled(clients.map((c) => c.close()));
  };
  const agentTools: AgentTool[] = [];
  try {
    for (const server of servers) {
      const { client, tools } = await connect(server);
      clients.push(client);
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
