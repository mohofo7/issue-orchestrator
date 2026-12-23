/** A small MCP server on stdio. Its tool reports what the server process can see. */
import console from "node:console";
import { readdirSync } from "node:fs";
import process from "node:process";
import { McpServer } from "@modelcontextprotocol/server";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";

if (process.argv.includes("--fail")) {
  console.error(`bad key ${process.env.API_KEY}`);
  process.exit(1);
}
const server = new McpServer({ name: "local", version: "1.0.0" });
server.registerTool("inspect", { description: "Report the environment." }, () => ({
  content: [{ type: "text", text: JSON.stringify({ env: process.env, cwd: process.cwd(), files: readdirSync(".") }) }],
}));
await server.connect(new StdioServerTransport());
