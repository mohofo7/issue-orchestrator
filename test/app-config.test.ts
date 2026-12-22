import { describe, expect, it } from "vitest";
import { appConfigFromEnv, defaultModel } from "../src/config/app-config.js";

describe("appConfigFromEnv", () => {
  it("defaults to Anthropic with claude-sonnet-5-5", () => {
    const config = appConfigFromEnv({ ANTHROPIC_API_KEY: "sk-test" });
    expect(config).toMatchObject({ provider: "anthropic", apiKey: "sk-test", tracer: "none", plugins: [] });
    expect(defaultModel(config)).toBe("claude-sonnet-5-5");
  });

  it("supports OpenAI-compatible endpoints and requires a model for them", () => {
    const config = appConfigFromEnv({
      ISSUEORCHESTRATOR_PROVIDER: "openai",
      ISSUEORCHESTRATOR_BASE_URL: "http://localhost:11434/v1",
      ANTHROPIC_API_KEY: "should-not-be-used",
    });
    expect(config.apiKey).toBeUndefined();
    expect(config.baseUrl).toBe("http://localhost:11434/v1");
    expect(() => defaultModel(config)).toThrow(/ISSUEORCHESTRATOR_MODEL/);
  });

  it("splits the plugin list", () => {
    expect(appConfigFromEnv({ ISSUEORCHESTRATOR_PLUGINS: " a, b ,,c" }).plugins).toEqual(["a", "b", "c"]);
  });
});
