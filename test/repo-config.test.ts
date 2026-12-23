import { describe, expect, it } from "vitest";
import { parseMcpCredentials } from "../src/config/mcp-credentials.js";
import { formatSkill, parseSkill } from "../src/config/skill-file.js";
import { defaultRepoConfig, parseRepoConfig } from "../src/config/repo-config.js";

describe("parseRepoConfig", () => {
  it("uses safe defaults when the file is missing or empty", () => {
    expect(parseRepoConfig(null)).toEqual({ ok: true, config: defaultRepoConfig });
    expect(parseRepoConfig("  \n")).toEqual({ ok: true, config: defaultRepoConfig });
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

  it("wants https and a tool list for MCP servers", () => {
    const parse = (url: string, tools: string) =>
      parseRepoConfig(`mcpServers:\n  docs:\n    url: ${url}\n    tools: ${tools}`).ok;
    expect(parse("https://mcp.example.com/mcp", "[lookup]")).toBe(true);
    expect(parse("https://mcp.example.com/mcp", "[]")).toBe(false);
    expect(parse("http://mcp.example.com/mcp", "[lookup]")).toBe(false);
    expect(parse("http://localhost.evil.test/mcp", "[lookup]")).toBe(false);
  });
});

describe("parseMcpCredentials", () => {
  it("ties each header to one address", () => {
    expect(
      parseMcpCredentials(
        "https://a.test/mcp Authorization: Bearer x:y\n\n  https://a.test X-Team: core\nhttps://b.test Key: 1",
      ),
    ).toEqual({
      "https://a.test": { Authorization: "Bearer x:y", "X-Team": "core" },
      "https://b.test": { Key: "1" },
    });
  });

  it("explains bad lines without repeating them", () => {
    for (const line of ["docs Bearer hunter2", "Authorization: hunter2"]) {
      expect(() => parseMcpCredentials(line)).toThrow(/^mcp-credentials line 1 must look like: [^]*<token>$/);
    }
    expect(() => parseMcpCredentials("https://a.test Authorization: Bearer ")).toThrow(/Is its secret set/);
  });
});

describe("skill files", () => {
  it("round-trips, and keeps fields it doesn't know", () => {
    const old = "---\nname: x\ndescription: old\nlicense: MIT\n---\n\nOld body\n";
    const skill = { name: "tests", description: 'Use: "always"', body: "# Hi\n\n---\n\ntext" };
    const text = formatSkill(skill, old);
    expect(parseSkill("tests", text)).toEqual(skill);
    expect(text).toContain("license: MIT");
    expect(() => parseSkill("tests", "---\nname: x\n---\nbody")).toThrow(/description/);
  });
});
