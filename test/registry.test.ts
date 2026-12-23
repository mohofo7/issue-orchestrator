import { afterEach, describe, expect, it, vi } from "vitest";
import { createRuntime } from "../src/runtime.js";
import { silentLogger } from "../src/core/logger.js";
import { loadPlugins, PluginRegistry } from "../src/plugins/registry.js";
import { appConfigSchema } from "../src/config/app-config.js";

describe("plugins", () => {
  it("fails clearly on an unknown provider", async () => {
    const config = appConfigSchema.parse({ provider: "nope", model: "m" });
    await expect(createRuntime(config, silentLogger)).rejects.toThrow(/Unknown provider "nope".*anthropic, openai/);
  });

  it("needs a default model", async () => {
    const config = appConfigSchema.parse({ provider: "openai", apiKey: "k" });
    await expect(createRuntime(config, silentLogger)).rejects.toThrow(/ISSUEORCHESTRATOR_MODEL/);
  });

  it("loads a plugin module that adds a provider", async () => {
    const config = appConfigSchema.parse({
      provider: "echo",
      model: "echo-1",
      plugins: [new URL("./fixtures/echo-plugin.ts", import.meta.url).href],
    });
    const runtime = await createRuntime(config, silentLogger);
    const res = await runtime.llm.generate({
      model: "echo-1",
      system: "",
      messages: [{ role: "user", content: "hi" }],
      maxTokens: 10,
    });
    expect(res.text).toBe("echo: hi");
  });

  it("rejects modules that aren't plugins", async () => {
    await expect(loadPlugins(new PluginRegistry(), ["node:path"])).rejects.toThrow(/not an IssueOrchestrator plugin/);
  });
});

describe("selectProvider", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends each provider's key only to its own address", async () => {
    const calls: { host: string; headers: string }[] = [];
    vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
      const headers = JSON.stringify([...new Headers(init?.headers)]);
      calls.push({ host: new URL(url instanceof Request ? url.url : url).host, headers });
      return new Response("{}", { status: 400 });
    });
    const config = appConfigSchema.parse({
      provider: "openai",
      apiKey: "router-key",
      baseUrl: "https://router.test/v1",
      model: "m",
      apiKeys: { anthropic: "claude-key", openai: "openai-key" },
    });
    const runtime = await createRuntime(config, silentLogger);
    for (const name of ["openai", "anthropic"]) {
      const { llm } = runtime.selectProvider!(name);
      const request = { model: "m", system: "", messages: [{ role: "user" as const, content: "hi" }], maxTokens: 10 };
      await expect(llm.generate(request)).rejects.toThrow();
    }
    expect(calls).toEqual([
      { host: "router.test", headers: expect.stringContaining("router-key") },
      { host: "api.anthropic.com", headers: expect.stringContaining("claude-key") },
    ]);
    expect(calls[1]!.headers).not.toContain("router-key");
  });

  it("explains a provider that isn't set up", async () => {
    const runtime = await createRuntime(appConfigSchema.parse({ apiKey: "k" }), silentLogger);
    expect(() => runtime.selectProvider!("openai")).toThrow(/no API key for provider "openai".*openai-api-key/);
    expect(() => runtime.selectProvider!("nope")).toThrow(/Unknown provider "nope"/);
  });
});
