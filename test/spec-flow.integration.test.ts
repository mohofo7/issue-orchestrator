/**
 * End-to-end spec flow with the real Octokit and Anthropic SDK clients, pointed
 * at a local fake server that plays both GitHub's REST API and Anthropic's API.
 */
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Octokit } from "@octokit/core";
import { afterAll, beforeAll, expect, it } from "vitest";
import { specCommand } from "../src/commands/spec.js";
import { toIssueOrchestratorEvent } from "../src/core/events.js";
import { silentLogger } from "../src/core/logger.js";
import { handleEvent } from "../src/core/orchestrator.js";
import { createGitHubClient } from "../src/github/client.js";
import { createAnthropicProvider } from "../src/llm/anthropic.js";
import { localSandbox } from "../src/sandbox/local.js";
import { noopTracer } from "../src/tracing/noop.js";
import { sendAnthropicStream } from "./helpers/anthropic-sse.js";

const b64 = (s: string) => Buffer.from(s).toString("base64");
const files: Record<string, string> = {
  "README.md": "# Demo app",
  "src/greet.ts": "export const greet = (name: string) => `Hi ${name}`;",
  ".env": "SECRET=do-not-leak",
};

let server: Server;
let baseUrl = "";
const postedComments: string[] = [];
const anthropicBodies: { model: string; messages: { content: string }[] }[] = [];

async function readBody(req: IncomingMessage): Promise<string> {
  let data = "";
  for await (const chunk of req) data += chunk;
  return data;
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://x");
    const send = (status: number, body: unknown) =>
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
    const route = `${req.method} ${url.pathname}`;

    if (route === "POST /v1/messages") {
      anthropicBodies.push(JSON.parse(await readBody(req)));
      return sendAnthropicStream(res, {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: "claude-sonnet-5-5",
        content: [{ type: "text", text: "## Goal\nGreet politely." }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 500, output_tokens: 100 },
      });
    }
    if (route === "GET /repos/acme/demo/issues/12") {
      return send(200, {
        number: 12,
        title: "Make greet polite",
        body: "greet should say Hello",
        user: { login: "dana" },
      });
    }
    if (route === "GET /repos/acme/demo/collaborators/dana/permission") return send(200, { permission: "admin" });
    if (route === "GET /repos/acme/demo")
      return send(200, { default_branch: "main", clone_url: "https://example.test/acme/demo.git" });
    if (route === "GET /repos/acme/demo/git/trees/main") {
      return send(200, { tree: Object.keys(files).map((path) => ({ path, type: "blob" })) });
    }
    const contents = url.pathname.match(/^\/repos\/acme\/demo\/contents\/(.+)$/);
    if (req.method === "GET" && contents) {
      const content = files[decodeURIComponent(contents[1]!)];
      return content === undefined
        ? send(404, { message: "Not Found" })
        : send(200, { type: "file", content: b64(content) });
    }
    if (route === "POST /repos/acme/demo/issues/12/comments") {
      postedComments.push(JSON.parse(await readBody(req)).body);
      return send(201, { id: 1, html_url: "https://github.com/acme/demo/issues/12#c1" });
    }
    send(404, { message: `unexpected ${route}` });
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

it("turns a labeled issue into a spec comment", async () => {
  const event = toIssueOrchestratorEvent("issues", {
    action: "labeled",
    issue: { number: 12 },
    label: { name: "ai:spec" },
    repository: { name: "demo", owner: { login: "acme" } },
    sender: { login: "dana", type: "User" },
  });
  expect(event).not.toBeNull();

  const github = createGitHubClient(new Octokit({ auth: "test-token", baseUrl }), async () => "test-token");
  const llm = createAnthropicProvider({ apiKey: "test-key", baseUrl });
  await handleEvent(
    {
      commands: [specCommand],
      llm,
      defaultModel: "claude-sonnet-5-5",
      tracer: noopTracer,
      sandbox: localSandbox,
      tools: [],
      log: silentLogger,
    },
    github,
    event!,
  );

  expect(anthropicBodies).toHaveLength(1);
  const prompt = anthropicBodies[0]!.messages[0]!.content;
  expect(anthropicBodies[0]!.model).toBe("claude-sonnet-5-5");
  expect(prompt).toContain("greet should say Hello");
  expect(prompt).toContain("export const greet");
  expect(prompt).not.toContain("do-not-leak");

  expect(postedComments).toHaveLength(1);
  expect(postedComments[0]).toContain("## Goal\nGreet politely.");
  expect(postedComments[0]).toContain("500 in / 100 out tokens");
});
