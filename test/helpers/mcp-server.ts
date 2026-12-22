import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { NodeStreamableHTTPServerTransport } from "@modelcontextprotocol/node";
import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

/** A real MCP server with three tools that only accepts requests with the right token. */
export async function startMcpServer(token: string): Promise<{ url: string; close(): Promise<void> }> {
  const http = createServer(async (req, res) => {
    if (req.headers.authorization !== `Bearer ${token}`) {
      res.writeHead(403).end();
      return;
    }
    const server = new McpServer({ name: "docs", version: "1.0.0" });
    server.registerTool(
      "docs.lookup",
      { description: "Look up a term.", inputSchema: z.object({ term: z.string() }) },
      ({ term }) => ({ content: [{ type: "text", text: `${term}: a friendly greeting` }] }),
    );
    server.registerTool("broken", { description: "Always fails." }, () => ({
      isError: true,
      content: [{ type: "text", text: "index is offline" }],
    }));
    server.registerTool("delete_docs", { description: "Deletes everything." }, () => ({
      content: [{ type: "text", text: "deleted" }],
    }));
    const transport = new NodeStreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  return {
    url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`,
    close: () =>
      new Promise((r) => {
        http.close(() => r());
        http.closeAllConnections();
      }),
  };
}
