import { describe, expect, it } from "vitest";
import { parseMcpCredentials } from "../src/config/mcp-credentials.js";
import { parseSkill } from "../src/config/skill-file.js";
import { configForStep, defaultRepoConfig, parseRepoConfig } from "../src/config/repo-config.js";

describe("parseRepoConfig", () => {
  it("uses safe defaults when the file is missing or empty", () => {
    expect(parseRepoConfig(null)).toEqual({ ok: true, config: defaultRepoConfig });
    expect(parseRepoConfig("  \n")).toEqual({ ok: true, config: defaultRepoConfig });
    expect(defaultRepoConfig).toMatchObject({
      triggers: { specLabel: "ai:spec", buildLabel: "ai:build", autoReview: false },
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
    expect(result.config.triggers).toEqual({ specLabel: "needs-spec", buildLabel: "ai:build", autoReview: false });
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

describe("steps", () => {
  const yml = `
model: shared
maxCostUsd: 1
allowedCommands: [npm test]
mcpServers:
  docs: { url: "https://a.test", tools: [x] }
  wiki: { url: "https://b.test", tools: [y] }
steps:
  spec: { model: small, effort: low, thinking: off }
  build: { model: big, maxCostUsd: 5, mcpServers: [docs] }
  fix: { allowedCommands: [], mcpServers: [], skills: [tests] }
`;

  it("uses a step's own settings over the shared ones", () => {
    const result = parseRepoConfig(yml);
    if (!result.ok) throw new Error(result.error);
    const step = (name: string) => configForStep(result.config, name);
    expect(step("spec")).toMatchObject({ model: "small", maxCostUsd: 1, effort: "low", thinking: "off", cache: "5m" });
    expect(step("build")).toMatchObject({ model: "big", maxCostUsd: 5, allowedCommands: ["npm test"] });
    expect(Object.keys(step("build").mcpServers)).toEqual(["docs"]);
    expect(step("fix")).toMatchObject({ model: "shared", allowedCommands: [], mcpServers: {}, skills: ["tests"] });
    expect(step("a-plugin-command")).toEqual(result.config);
  });

  it("lets every step name its own provider", () => {
    for (const name of ["spec", "split", "build", "fix", "review"]) {
      const result = parseRepoConfig(`provider: anthropic\nsteps: { ${name}: { provider: openai, model: gpt } }`);
      if (!result.ok) throw new Error(result.error);
      expect(configForStep(result.config, name)).toMatchObject({ provider: "openai", model: "gpt" });
    }
  });

  it("rejects settings a step can't use, loose limits and unknown servers", () => {
    const error = (text: string) => {
      const result = parseRepoConfig(text);
      return result.ok ? "" : result.error;
    };
    expect(error("steps: { spec: { commandTimeoutSeconds: 60 } }")).toMatch(/commandTimeoutSeconds/);
    for (const step of ["spec", "review"]) {
      for (const tool of ["write_file", "run_command", "plugin_tool"]) {
        expect(error(`steps: { ${step}: { tools: [${tool}] } }`)).toMatch(/read_file/);
      }
      expect(error(`steps: { ${step}: { mcpServers: [docs] } }`)).toMatch(/Not listed in mcpServers: docs/);
    }
    expect(error("steps: { deploy: {} }")).toMatch(/deploy/);
    expect(error("steps: { review: { allowedCommands: [npm test] } }")).toMatch(/allowedCommands/);
    expect(error("steps: { review: { setupCommands: [npm ci] } }")).toMatch(/setupCommands/);
    expect(error("model: m\nsteps: { fix: { provider: openai } }")).toMatch(/Set a model for this step too/);
    expect(error("effort: extreme")).toMatch(/effort/);
    expect(error("steps: { build: { maxCostUsd: 500 } }")).toMatch(/maxCostUsd/);
    expect(error("steps: { fix: { mcpServers: [docs] } }")).toMatch(/Not listed in mcpServers: docs/);
  });
});

describe("mcpServers", () => {
  it("takes a url or a command, not both or neither", () => {
    const parse = (server: string) => parseRepoConfig(`mcpServers: { docs: { ${server}, tools: [x] } }`);
    expect(parse("command: npx, args: [-y, docs@1]").ok).toBe(true);
    for (const [server, message] of [
      ["command: npx, url: 'https://a.test'", /either url or command/],
      ["args: [x]", /either url or command/],
      ["url: 'https://a.test', args: [x]", /args only works with command/],
      ["command: npx -y docs", /put its arguments in args/],
    ] as const) {
      expect(parse(server)).toMatchObject({ ok: false, error: expect.stringMatching(message) });
    }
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

  it("ties each variable to one command line", () => {
    expect(parseMcpCredentials("npx  -y docs@1 --mode=ro API_KEY=a=b c\nnpx -y docs@1 --mode=ro TEAM=core")).toEqual({
      "npx -y docs@1 --mode=ro": { API_KEY: "a=b c", TEAM: "core" },
    });
    expect(() => parseMcpCredentials("npx docs API_KEY=")).toThrow(/Is its secret set/);
  });

  it("explains bad lines without repeating them", () => {
    for (const line of ["docs Bearer hunter2", "Authorization: hunter2", "https://a.test API_KEY=hunter2"]) {
      expect(() => parseMcpCredentials(line)).toThrow(/^mcp-credentials line 1 must look like: [^]*<token>$/);
    }
    expect(() => parseMcpCredentials("https://a.test Authorization: Bearer ")).toThrow(/Is its secret set/);
  });
});

describe("skill files", () => {
  it("reads a skill file and requires a description", () => {
    const text = '---\nname: x\ndescription: "Use: always"\nlicense: MIT\n---\n\n# Hi\n\n---\n\ntext\n';
    expect(parseSkill("tests", text)).toEqual({
      name: "tests",
      description: "Use: always",
      body: "# Hi\n\n---\n\ntext",
    });
    expect(() => parseSkill("tests", "---\nname: x\n---\nbody")).toThrow(/description/);
  });
});
