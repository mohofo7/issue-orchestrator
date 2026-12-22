import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { parseRepoConfig } from "../src/config/repo-config.js";
import type { SettingsStore } from "../src/plugins/types.js";
import { createPostgresStore } from "../src/settings/postgres.js";
import { GLOBAL_SCOPE, repoScope, Settings } from "../src/settings/settings.js";
import { createSqliteStore } from "../src/settings/sqlite.js";

const secret = "a-test-secret-that-is-32-chars-long";
const postgresUrl = process.env.TEST_POSTGRES_URL; // set in CI

const stores: [string, () => Promise<SettingsStore>][] = [
  ["sqlite", async () => createSqliteStore(`sqlite:${await mkdtemp(join(tmpdir(), "io-settings-"))}/new/io.db`)],
  ...(postgresUrl
    ? ([["postgres", () => createPostgresStore(postgresUrl)]] satisfies [string, () => Promise<SettingsStore>][])
    : []),
];

describe.each(stores)("%s store", (_name, open) => {
  let store: SettingsStore;
  beforeEach(async () => {
    store = await open();
    for (const r of await store.list("t")) await store.delete("t", r.key);
  });
  afterEach(() => store.close());

  it("adds, replaces, lists in order and deletes, one scope at a time", async () => {
    await store.set("t", "b", "1", "dana");
    await store.set("t", "a", "2", "dana");
    await store.set("t", "b", "3", "lee");
    expect(await store.list("t")).toMatchObject([
      { key: "a", value: "2", updatedBy: "dana" },
      { key: "b", value: "3", updatedBy: "lee", updatedAt: expect.stringMatching(/^\d{4}-.*Z$/) },
    ]);
    expect(await store.list("other")).toEqual([]);
    await store.delete("t", "b");
    expect((await store.list("t")).map((r) => r.key)).toEqual(["a"]);
  });
});

it("keeps sqlite data after a restart", async () => {
  const url = `sqlite:${await mkdtemp(join(tmpdir(), "io-settings-"))}/io.db`;
  const first = await createSqliteStore(url);
  await first.set("t", "k", "1", "dana");
  await first.close();
  expect(await (await createSqliteStore(url)).list("t")).toHaveLength(1);
});

describe("Settings", () => {
  let store: SettingsStore;
  let settings: Settings;
  beforeEach(async () => {
    store = await createSqliteStore("sqlite::memory:");
    settings = new Settings(store, secret);
  });

  const docs = { name: "docs", url: "https://mcp.test/", header: "Authorization" };

  it("layers defaults, shared settings, repo settings and the yml", async () => {
    await settings.saveConfig(
      GLOBAL_SCOPE,
      { model: "shared", maxIterations: 5, maxCostUsd: 1, triggers: { specLabel: "shared-spec" } },
      "op",
    );
    await settings.saveConfig(
      repoScope(1),
      { model: "repo", maxIterations: 6, triggers: { buildLabel: "repo-build" }, allowedCommands: ["npm test"] },
      "dana",
    );
    const { config } = await settings.forRepo(1);
    expect(parseRepoConfig("model: yml\nallowedCommands: []", config)).toMatchObject({
      ok: true,
      config: {
        model: "yml",
        maxIterations: 6,
        maxCostUsd: 1,
        commandTimeoutSeconds: 300,
        allowedCommands: [],
        triggers: { specLabel: "shared-spec", buildLabel: "repo-build" },
      },
    });
    expect(parseRepoConfig(null, (await settings.forRepo(2)).config)).toMatchObject({ config: { model: "shared" } });
  });

  it("lets a repo skill replace a shared one", async () => {
    const skill = (name: string, body: string) => ({ name, description: "d", body });
    await settings.saveSkill(GLOBAL_SCOPE, skill("tests", "shared"), "op");
    await settings.saveSkill(GLOBAL_SCOPE, skill("style", "shared"), "op");
    await settings.saveSkill(repoScope(1), skill("tests", "repo"), "dana");
    const bodies = async (id: number) =>
      Object.fromEntries((await settings.forRepo(id)).skills.map((s) => [s.name, s.body]));
    expect(await bodies(1)).toEqual({ tests: "repo", style: "shared" });
    expect(await bodies(2)).toEqual({ tests: "shared", style: "shared" });
  });

  it("gives an MCP server only to chosen repos, and only once tools are allowed", async () => {
    const repos = [{ id: 1, name: "acme/demo" }];
    await settings.saveMcpServer({ ...docs, repos, tools: [] }, "Bearer t", "op");
    expect((await settings.forRepo(1)).mcpServers).toEqual([]);
    await settings.saveMcpServer({ ...docs, repos, tools: ["lookup"] }, undefined, "op");
    const [server] = (await settings.forRepo(1)).mcpServers;
    expect(server).toMatchObject({ name: "docs", tools: ["lookup"] });
    expect(server!.headers()).toEqual({ Authorization: "Bearer t" });
    expect((await settings.forRepo(2)).mcpServers).toEqual([]);
  });

  it("encrypts credentials and explains a changed secret", async () => {
    await settings.saveMcpServer({ ...docs, repos: [{ id: 1, name: "a/b" }], tools: ["x"] }, "Bearer hunter2", "op");
    expect(JSON.stringify(await store.list(GLOBAL_SCOPE))).not.toContain("hunter2");
    const other = new Settings(store, "another-secret-that-is-32-chars-long");
    const [server] = (await other.forRepo(1)).mcpServers;
    expect(() => server!.headers()).toThrow(/ISSUEORCHESTRATOR_SECRET changed/);
  });
});
