/** The Langfuse tracer against a fake Langfuse server that records what it receives. */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { gunzipSync } from "node:zlib";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createLangfuseTracer, langfuseOptionsFromEnv } from "../src/tracing/langfuse.js";

let server: Server;
let baseUrl = "";
const exported: { path: string; auth: string; body: string }[] = [];

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    exported.push({
      path: req.url ?? "",
      auth: req.headers.authorization ?? "",
      body: (req.headers["content-encoding"] === "gzip"
        ? gunzipSync(Buffer.concat(chunks))
        : Buffer.concat(chunks)
      ).toString("latin1"),
    });
    if (req.url === "/api/public/projects") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data: [{ id: "proj_1" }] }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end("{}");
  });
  await new Promise<void>((r) => server.listen(0, r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

it("needs both keys", () => {
  expect(() => langfuseOptionsFromEnv({ LANGFUSE_PUBLIC_KEY: "pk" })).toThrow(/LANGFUSE_SECRET_KEY/);
});

it("exports one trace with spans, tool calls and generations, and links to it", async () => {
  const tracer = createLangfuseTracer({ publicKey: "pk-lf-test", secretKey: "sk-lf-test", baseUrl });
  const trace = await tracer.startTrace("issueorchestrator.build", { repo: "acme/demo", issue: 4 });
  expect(trace.url).toMatch(new RegExp(`^${baseUrl}/project/proj_1/traces/[0-9a-f]{32}$`));

  await trace.span("read_issue", async () => "ok");
  await trace.span("tool:read_file", async () => "file text", { path: "a.ts" });
  await expect(trace.span("tool:run_command", () => Promise.reject(new Error("boom")))).rejects.toThrow("boom");
  trace.generation(
    "llm:1",
    { model: "claude-sonnet-5-5", system: "sys", messages: [{ role: "user", content: "hi" }], maxTokens: 100 },
    {
      text: "done",
      toolCalls: [],
      model: "claude-sonnet-5-5",
      stopReason: "end",
      usage: { inputTokens: 1200, outputTokens: 3, cacheReadTokens: 1000 },
    },
    0.000054,
    new Date(Date.now() - 1000),
  );
  await trace.end({ output: "ok" });

  const otel = exported.filter((e) => e.path.includes("/otel/"));
  expect(otel.length).toBeGreaterThan(0);
  const all = otel.map((e) => e.body).join("");
  for (const name of [
    "issueorchestrator.build",
    "read_issue",
    "tool:read_file",
    "tool:run_command",
    "llm:1",
    "boom",
    '\\"input\\":200',
    "cache_read_input_tokens",
  ]) {
    expect(all, name).toContain(name);
  }
  expect(otel[0]!.auth).toBe(`Basic ${Buffer.from("pk-lf-test:sk-lf-test").toString("base64")}`);
});
