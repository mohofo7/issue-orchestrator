import { describe, expect, it, vi } from "vitest";
import { silentLogger } from "../src/core/logger.js";
import { createRuntime } from "../src/runtime.js";
import { appConfigFromEnv, defaultModel, pickCommandEnv } from "../src/config/app-config.js";

describe("appConfigFromEnv", () => {
  it("defaults to Anthropic with claude-sonnet-5-5", () => {
    const config = appConfigFromEnv({ ANTHROPIC_API_KEY: "sk-test" });
    expect(config).toMatchObject({
      provider: "anthropic",
      apiKeys: { anthropic: "sk-test" },
      tracer: "none",
      plugins: [],
    });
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
    expect(defaultModel(config)).toBeUndefined();
    expect(defaultModel({ ...config, model: "llama3" }, "anthropic")).toBe("claude-sonnet-5-5");
  });

  it("splits the plugin list", () => {
    expect(appConfigFromEnv({ ISSUEORCHESTRATOR_PLUGINS: " a, b ,,c" }).plugins).toEqual(["a", "b", "c"]);
  });
});

describe("sandbox", () => {
  it("offers Docker, and refuses an image that the local sandbox would ignore", async () => {
    const env = { ANTHROPIC_API_KEY: "sk", ISSUEORCHESTRATOR_SANDBOX_IMAGE: "python:3.13" };
    const { sandbox } = await createRuntime(
      appConfigFromEnv({ ...env, ISSUEORCHESTRATOR_SANDBOX: "docker" }),
      silentLogger,
    );
    expect(sandbox.name).toBe("docker");
    await expect(createRuntime(appConfigFromEnv(env), silentLogger)).rejects.toThrow(/sandbox is "local"/);
  });
});

describe("command env", () => {
  it("takes only the variables the operator names", async () => {
    vi.stubEnv("DATABASE_URL", "postgres://localhost/test");
    const config = appConfigFromEnv({ ANTHROPIC_API_KEY: "sk", ISSUEORCHESTRATOR_COMMAND_ENV: "DATABASE_URL" });
    const { commandEnv } = await createRuntime(config, silentLogger);
    vi.unstubAllEnvs();
    expect(commandEnv).toEqual({ DATABASE_URL: "postgres://localhost/test" });
  });

  it.each([
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "openai_api_key", // names ignore case on Windows
    "ISSUEORCHESTRATOR_API_KEY",
    "LANGFUSE_SECRET_KEY",
    "GITHUB_TOKEN",
    "GITHUB_PRIVATE_KEY",
    "GITHUB_WEBHOOK_SECRET",
    "ACTIONS_RUNTIME_TOKEN",
    "INPUT_API-KEY",
  ])("never passes on IssueOrchestrator's own %s", (name) => {
    expect(() => pickCommandEnv([name], { [name]: "secret" })).toThrow(/^(?!.*secret).*can't be passed to commands/);
  });

  it("rejects a variable that isn't set, and a value in place of a name without repeating it", () => {
    expect(() => pickCommandEnv(["JAVA_HOME"], {})).toThrow(/JAVA_HOME.*isn't set/);
    // GitHub turns a missing secret into an empty string.
    expect(() => pickCommandEnv(["DATABASE_URL"], { DATABASE_URL: "" })).toThrow(/DATABASE_URL.*empty/);
    expect(() => pickCommandEnv(["TOKEN=hunter2"], {})).toThrow(/^(?!.*hunter2).*only names/);
  });
});
