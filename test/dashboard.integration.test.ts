/** The dashboard over real HTTP, against a fake GitHub and a real MCP server. */
import { generateKeyPairSync } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Logger } from "../src/core/logger.js";
import type { Runtime } from "../src/core/orchestrator.js";
import { dashboardConfigFromEnv } from "../src/dashboard/config.js";
import { localSandbox } from "../src/sandbox/local.js";
import { createIssueOrchestratorServer } from "../src/server.js";
import { GLOBAL_SCOPE, repoScope, Settings } from "../src/settings/settings.js";
import { createSqliteStore } from "../src/settings/sqlite.js";
import { noopTracer } from "../src/tracing/noop.js";
import { type FakeRepo, startFakeGitHub } from "./helpers/fake-github.js";
import { startMcpServer } from "./helpers/mcp-server.js";

const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();

let repos: Record<string, FakeRepo>;
let github: Awaited<ReturnType<typeof startFakeGitHub>>;
let mcp: Awaited<ReturnType<typeof startMcpServer>>;
let settings: Settings;
let server: Server;
let base: string;
let log: Logger;

beforeEach(async () => {
  repos = {
    "acme/demo": { id: 1, permissions: { dana: "admin", lee: "write" } },
    "other/private": { id: 2, permissions: { mallory: "admin" } },
  };
  github = await startFakeGitHub(repos);
  mcp = await startMcpServer("docs-token");
  settings = new Settings(await createSqliteStore("sqlite::memory:"), "a-test-secret-that-is-32-chars-long");
  log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const runtime: Runtime = {
    commands: [],
    llm: { name: "none", generate: () => Promise.reject(new Error("unused")) },
    defaultModel: "m",
    tracer: noopTracer,
    sandbox: localSandbox,
    tools: [],
    settings,
    log,
  };
  server = createIssueOrchestratorServer(runtime, {
    appId: "1",
    privateKey: pem,
    webhookSecret: "s",
    apiBaseUrl: github.apiBaseUrl,
    dashboard: { clientId: "client-id", clientSecret: "client-secret", admins: ["olga"] },
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  github.callback = `${base}/dashboard/callback`;
});
afterEach(async () => {
  server.closeAllConnections();
  server.close();
  await Promise.all([github.close(), mcp.close()]);
});

const cookiesOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0]!)
    .join("; ");

/** Signs in the way a browser would, and returns helpers that carry the session. */
async function signIn(login: string) {
  github.nextLogin = login;
  const start = await fetch(`${base}/dashboard/login`, { redirect: "manual" });
  const authorize = await fetch(start.headers.get("location")!, { redirect: "manual" });
  const callback = await fetch(authorize.headers.get("location")!, {
    redirect: "manual",
    headers: { cookie: cookiesOf(start) },
  });
  expect(callback.status).toBe(303);
  const cookie = cookiesOf(callback);
  const get = async (path: string) => {
    const res = await fetch(base + path, { headers: { cookie }, redirect: "manual" });
    return { status: res.status, text: await res.text() };
  };
  const post = async (path: string, form: [string, string][] = [], headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, {
      method: "POST",
      redirect: "manual",
      headers: { cookie, "sec-fetch-site": "same-origin", ...headers },
      body: new URLSearchParams(form),
    });
    return { status: res.status, location: res.headers.get("location"), text: await res.text() };
  };
  return { get, post };
}

describe("access", () => {
  it("asks for sign-in and sends strict headers", async () => {
    const res = await fetch(`${base}/dashboard`);
    expect(await res.text()).toContain("Sign in with GitHub");
    expect(res.headers.get("content-security-policy")).toContain("default-src 'none'");
    expect((await fetch(`${base}/dashboard/repos/acme/demo`)).status).toBe(401);
    expect((await fetch(`${base}/dashboardx`)).status).toBe(404);
  });

  it("refuses a callback that this browser didn't start", async () => {
    const start = await fetch(`${base}/dashboard/login`, { redirect: "manual" });
    for (const headers of [{ cookie: "" }, { cookie: cookiesOf(start) }]) {
      const res = await fetch(`${base}/dashboard/callback?code=dana&state=forged`, { headers, redirect: "manual" });
      expect(res.status).toBe(400);
      expect(res.headers.getSetCookie()).toEqual([]);
    }
  });

  it("sets protected session cookies and ends the session on sign-out", async () => {
    const dana = await signIn("dana");
    expect((await dana.get("/dashboard")).text).toContain("acme/demo");
    await dana.post("/dashboard/logout");
    expect((await dana.get("/dashboard/repos/acme/demo")).status).toBe(401);
    const start = await fetch(`${base}/dashboard/login`, { redirect: "manual" });
    expect(start.headers.get("set-cookie")).toMatch(/^__Host-.*HttpOnly; Secure; SameSite=Lax$/);
  });

  it("lets only repo admins open and change a repo", async () => {
    for (const [login, path] of [
      ["lee", "/dashboard/repos/acme/demo"], // can push, but isn't an admin
      ["dana", "/dashboard/repos/other/private"],
      ["olga", "/dashboard/repos/acme/demo"], // instance admins get no extra repo access
      ["dana", "/dashboard/repos/acme/missing"],
    ] as const) {
      const user = await signIn(login);
      expect((await user.get(path)).status).toBe(404);
      expect((await user.post(path, [["model", "x"]])).status).toBe(404);
      expect((await user.post(`${path}/skills/edit`, [["name", "x"]])).status).toBe(404);
    }
    expect(await settings.getConfig(repoScope(1))).toEqual({});
  });

  it("checks admin rights again on every request", async () => {
    const dana = await signIn("dana");
    expect((await dana.get("/dashboard/repos/acme/demo")).status).toBe(200);
    repos["acme/demo"]!.permissions.dana = "read";
    expect((await dana.post("/dashboard/repos/acme/demo", [["model", "x"]])).status).toBe(404);
  });

  it("keeps defaults and MCP servers to instance admins", async () => {
    const dana = await signIn("dana");
    for (const path of [
      "/dashboard/defaults",
      "/dashboard/defaults/skills/edit",
      "/dashboard/mcp",
      "/dashboard/mcp/edit",
    ]) {
      expect((await dana.get(path)).status).toBe(403);
      expect((await dana.post(path, [["model", "x"]])).status).toBe(403);
    }
    const olga = await signIn("olga");
    expect((await olga.post("/dashboard/defaults", [["model", "shared"]])).status).toBe(303);
    expect(await settings.getConfig(GLOBAL_SCOPE)).toEqual({ model: "shared" });
  });

  it("blocks form posts from other sites", async () => {
    const dana = await signIn("dana");
    for (const site of ["cross-site", "same-site", "none", ""]) {
      const res = await dana.post("/dashboard/repos/acme/demo", [["model", "x"]], { "sec-fetch-site": site });
      expect(res.status).toBe(403);
    }
  });
});

describe("config and skills", () => {
  const path = "/dashboard/repos/acme/demo";

  it("saves only the fields that are filled in", async () => {
    const dana = await signIn("dana");
    const res = await dana.post(path, [
      ["model", " claude-opus-5-5 "],
      ["triggers.specLabel", ""],
      ["allowedCommands", "npm test\r\n\r\nnpm run lint"],
      ["maxCostUsd", "0.5"],
      ["prompts.build", "Line one\r\nLine two"],
    ]);
    expect(res.location).toBe(`${path}?done=saved`);
    expect(await settings.getConfig(repoScope(1))).toEqual({
      model: "claude-opus-5-5",
      allowedCommands: ["npm test", "npm run lint"],
      maxCostUsd: 0.5,
      prompts: { build: "Line one\nLine two" },
    });
    expect((await dana.get(path)).text).toMatch(/name="model"[^>]*value="claude-opus-5-5"/);
  });

  it("shows errors next to the field and keeps what was typed", async () => {
    const dana = await signIn("dana");
    const res = await dana.post(path, [
      ["maxIterations", "9999"],
      ["maxCostUsd", "lots"],
      ["model", "<script>alert(1)</script>"],
    ]);
    expect(res.status).toBe(422);
    expect(res.text).toMatch(/id="maxIterations-error">\s*Enter a number/);
    expect(res.text).toContain('id="maxCostUsd-error"');
    expect(res.text).toContain('value="9999"');
    expect(res.text).not.toContain("<script>");
    expect(await settings.getConfig(repoScope(1))).toEqual({});
  });

  it("shows inherited values and what the yml overrides", async () => {
    await settings.saveConfig(GLOBAL_SCOPE, { maxIterations: 7 }, "olga");
    repos["acme/demo"]!.yml = "maxCostUsd: 0.25";
    const { text } = await (await signIn("dana")).get(path);
    expect(text).toMatch(/If blank:\s*<code>7<\/code>/);
    expect(text).toMatch(/Set to <code>0\.25<\/code> in\s+\.github\/issueorchestrator\.yml/);
    repos["acme/demo"]!.yml = "maxCostUsd: 999";
    expect((await (await signIn("dana")).get(path)).text).toContain("has a problem");
  });

  it("adds, edits and deletes a skill without changing its text", async () => {
    const dana = await signIn("dana");
    const body = '# Tests\n\n```ts\n  it("works", () => {});\n```\n\n    indented';
    const form = (description: string): [string, string][] => [
      ["name", "tests"],
      ["description", description],
      ["body", body],
    ];
    expect((await dana.post(`${path}/skills/edit`, form("When writing tests"))).status).toBe(303);
    expect(await settings.listSkills(repoScope(1))).toEqual([
      { name: "tests", description: "When writing tests", body },
    ]);
    const editor = (await dana.get(`${path}/skills/edit?name=tests`)).text;
    const shown = /<textarea\s+id="body"[^>]*>\n([^<]*)<\/textarea>/.exec(editor)![1]!;
    expect(shown.replace(/&#(\d+);/g, (_, c) => String.fromCharCode(Number(c)))).toBe(body);

    expect((await dana.post(`${path}/skills/edit`, form("again"))).text).toContain("already exists");
    expect((await dana.post(`${path}/skills/edit`, [["name", "Bad Name"]])).status).toBe(422);
    await dana.post(`${path}/skills/edit?name=tests`, form("Changed"));
    expect(await settings.listSkills(repoScope(1))).toMatchObject([{ description: "Changed" }]);
    await dana.post(`${path}/skills/delete?name=tests`);
    expect(await settings.listSkills(repoScope(1))).toEqual([]);
  });

  it("refuses oversized forms", async () => {
    const dana = await signIn("dana");
    expect((await dana.post(path, [["model", "x".repeat(300_000)]])).status).toBe(413);
  });
});

describe("MCP servers", () => {
  it("connects, offers tools, and never shows the credential", async () => {
    const olga = await signIn("olga");
    const fields = (extra: [string, string][] = [], url = mcp.url): [string, string][] => [
      ["name", "docs"],
      ["url", url],
      ["header", "Authorization"],
      ...extra,
    ];
    const bad = await olga.post("/dashboard/mcp/edit", fields([["repos", "acme/demo\nacme/typo"]]));
    expect(bad.text).toContain("isn&#39;t installed on: acme/typo");

    const edit = "/dashboard/mcp/edit?name=docs";
    const created = await olga.post(
      "/dashboard/mcp/edit",
      fields([
        ["repos", "acme/demo"],
        ["credential", "Bearer docs-token"],
      ]),
    );
    expect(created.location).toBe(`${edit}&done=saved`);
    const { text } = await olga.get(edit);
    expect(text).toMatch(/value="docs\.lookup"\s*\/>/); // offered, not ticked
    expect(text).toContain("One is saved.");
    expect(text).not.toContain("docs-token");
    expect((await settings.forRepo(1)).mcpServers).toEqual([]);

    await olga.post(
      edit,
      fields([
        ["repos", "acme/demo"],
        ["tools", "docs.lookup"],
      ]),
    );
    const [server] = (await settings.forRepo(1)).mcpServers;
    expect(server).toMatchObject({ tools: ["docs.lookup"] });
    expect(server!.headers()).toEqual({ Authorization: "Bearer docs-token" }); // kept when left blank
    expect((await (await signIn("dana")).get("/dashboard/repos/acme/demo")).text).toContain("The agent can use: docs.");

    // The saved credential can't be pointed at a new address without typing it again.
    const moved = await olga.post(edit, fields([["repos", "acme/demo"]], "https://evil.test/mcp"));
    expect(moved.status).toBe(422);
    expect(moved.text).toContain("enter the credential again");

    await olga.post("/dashboard/mcp/delete?name=docs");
    expect(await settings.listMcpServers()).toEqual([]);
  });

  it("explains a server it can't reach", async () => {
    await settings.saveMcpServer(
      { name: "down", url: "http://127.0.0.1:1/", header: "Authorization", repos: [], tools: ["kept"] },
      undefined,
      "olga",
    );
    const { status, text } = await (await signIn("olga")).get("/dashboard/mcp/edit?name=down");
    expect(status).toBe(200);
    expect(text).toContain("Couldn&#39;t connect to MCP server");
    expect(text).toMatch(/value="kept"\s+checked/);
  });
});

describe("dashboardConfigFromEnv", () => {
  const env = { GITHUB_CLIENT_ID: "id", GITHUB_CLIENT_SECRET: "s", ISSUEORCHESTRATOR_SECRET: "x".repeat(32) };

  it("is off by default and explains missing settings", () => {
    expect(dashboardConfigFromEnv({})).toBeNull();
    expect(() => dashboardConfigFromEnv({ GITHUB_CLIENT_ID: "id" })).toThrow(
      /GITHUB_CLIENT_SECRET.*ISSUEORCHESTRATOR_SECRET/,
    );
    expect(() => dashboardConfigFromEnv({ ...env, ISSUEORCHESTRATOR_SECRET: "short" })).toThrow(/32 characters/);
    expect(dashboardConfigFromEnv({ ...env, ISSUEORCHESTRATOR_ADMINS: "Olga, dana" })).toMatchObject({
      admins: ["olga", "dana"],
      databaseUrl: "sqlite:data/issueorchestrator.db",
    });
  });
});
