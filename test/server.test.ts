/** The real HTTP server: health check, signature checks and event routing. */
import { createHmac, generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Logger } from "../src/core/logger.js";
import type { Runtime } from "../src/core/orchestrator.js";
import type { Command } from "../src/plugins/types.js";
import { localSandbox } from "../src/sandbox/local.js";
import { createIssueOrchestratorServer } from "../src/server.js";
import { noopTracer } from "../src/tracing/noop.js";

const secret = "webhook-secret";
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const matches = vi.fn<Command["matches"]>(() => false);
const log: Logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
const runtime: Runtime = {
  commands: [{ name: "probe", matches, run: async () => {} }],
  llm: { name: "none", generate: () => Promise.reject(new Error("unused")) },
  defaultModel: "m",
  tracer: noopTracer,
  sandbox: localSandbox,
  tools: [],
  log,
};
// A fake GitHub API that refuses everything, so the core fails fast and logs it.
const fakeGitHub = createServer((_req, res) => res.writeHead(401, { "content-type": "application/json" }).end("{}"));
let server: ReturnType<typeof createIssueOrchestratorServer>;
let base = "";

beforeAll(async () => {
  await new Promise<void>((r) => fakeGitHub.listen(0, r));
  server = createIssueOrchestratorServer(runtime, {
    appId: "1",
    privateKey: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    webhookSecret: secret,
    apiBaseUrl: `http://127.0.0.1:${(fakeGitHub.address() as AddressInfo).port}`,
  });
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await new Promise<void>((r) => fakeGitHub.close(() => r()));
});

const payload = JSON.stringify({
  action: "labeled",
  issue: { number: 1 },
  label: { name: "ai:spec" },
  repository: { id: 99, name: "demo", owner: { login: "acme" } },
  sender: { login: "dana", type: "User" },
  installation: { id: 42 },
});

const deliver = (signature: string) =>
  fetch(`${base}/api/github/webhooks`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-github-event": "issues",
      "x-github-delivery": crypto.randomUUID(),
      "x-hub-signature-256": signature,
    },
    body: payload,
  });

it("answers the health check", async () => {
  const res = await fetch(`${base}/healthz`);
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("ok");
});

it("rejects deliveries with a bad signature", async () => {
  const res = await deliver("sha256=" + "0".repeat(64));
  expect(res.status).toBeGreaterThanOrEqual(400);
  expect(matches).not.toHaveBeenCalled();
});

it("accepts signed deliveries and routes them to the core", async () => {
  const signature = "sha256=" + createHmac("sha256", secret).update(payload).digest("hex");
  const res = await deliver(signature);
  expect(res.status).toBe(200);
  // The core runs in the background. Its first GitHub call fails here (the fake
  // GitHub refuses it), which it logs with the event's details: proof the event got through.
  await vi.waitFor(
    () =>
      expect(log.error).toHaveBeenCalledWith(
        "event handling failed",
        expect.objectContaining({ repo: "acme/demo", issue: 1, kind: "issue_labeled" }),
      ),
    { timeout: 4000 },
  );
});

it("returns 404 for anything else", async () => {
  expect((await fetch(`${base}/nope`)).status).toBe(404);
});
