import { describe, expect, it } from "vitest";
import { createRuntime } from "../src/runtime.js";
import { silentLogger } from "../src/core/logger.js";
import { loadPlugins, PluginRegistry } from "../src/plugins/registry.js";
import { appConfigSchema } from "../src/config/app-config.js";

describe("plugins", () => {
  it("fails clearly on an unknown provider", async () => {
    const config = appConfigSchema.parse({ provider: "nope", model: "m" });
    await expect(createRuntime(config, silentLogger)).rejects.toThrow(/Unknown provider "nope".*anthropic, openai/);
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
