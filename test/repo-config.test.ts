import { describe, expect, it } from "vitest";
import { defaultRepoConfig, parseRepoConfig } from "../src/config/repo-config.js";

describe("parseRepoConfig", () => {
  it("uses safe defaults when the file is missing or empty", () => {
    expect(parseRepoConfig(null)).toEqual({ ok: true, config: defaultRepoConfig, raw: {} });
    expect(parseRepoConfig("  \n")).toEqual({ ok: true, config: defaultRepoConfig, raw: {} });
    expect(defaultRepoConfig).toMatchObject({
      triggers: { specLabel: "ai:spec", buildLabel: "ai:build" },
      allowedCommands: [],
      maxIterations: 25,
      maxCostUsd: 2,
    });
  });

  it("reads overrides and keeps defaults for the rest", () => {
    const result = parseRepoConfig(`
model: claude-opus-5-5
triggers:
  specLabel: needs-spec
allowedCommands: ["npm test", "npm run lint"]
maxCostUsd: 0.5
`);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.config.model).toBe("claude-opus-5-5");
    expect(result.config.triggers).toEqual({ specLabel: "needs-spec", buildLabel: "ai:build" });
    expect(result.config.allowedCommands).toEqual(["npm test", "npm run lint"]);
    expect(result.config.maxIterations).toBe(25);
  });

  it("rejects invalid YAML", () => {
    const result = parseRepoConfig("model: [unclosed");
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error).toMatch(/Invalid YAML/);
  });

  it("rejects unknown keys, so typos and plugin settings can't sneak in", () => {
    const result = parseRepoConfig("maxIteration: 5\nplugins: [evil]");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toMatch(/maxIteration/);
  });

  it("enforces hard limits", () => {
    expect(parseRepoConfig("maxIterations: 1000").ok).toBe(false);
    expect(parseRepoConfig("maxCostUsd: 500").ok).toBe(false);
    expect(parseRepoConfig("maxCostUsd: -1").ok).toBe(false);
  });
});
