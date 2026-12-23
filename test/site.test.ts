/** The dashboard's logic outside the DOM: form, yml edits and GitHub calls. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { type McpRow, parseConfigForm, updateYaml } from "../site/config-form.js";
import { openRepo } from "../site/github.js";
import { parseRepoConfig } from "../src/config/repo-config.js";

const parse = (values: Record<string, string>, servers: McpRow[] = []) =>
  parseConfigForm((path) => values[path] ?? "", servers);

describe("parseConfigForm", () => {
  it("keeps only the fields that are filled in", () => {
    const docs = { name: "docs", url: "https://a.test/mcp", tools: "lookup\n\n search " };
    expect(
      parse({ model: " m ", allowedCommands: "npm ci\nnpm test", maxCostUsd: "0.5", "prompts.build": "a\nb" }, [docs]),
    ).toEqual({
      ok: true,
      config: {
        model: "m",
        allowedCommands: ["npm ci", "npm test"],
        maxCostUsd: 0.5,
        prompts: { build: "a\nb" },
        mcpServers: { docs: { url: "https://a.test/mcp", tools: ["lookup", "search"] } },
      },
    });
  });

  it("points each error at its field or server", () => {
    const result = parse({ maxIterations: "9999", maxCostUsd: "lots" }, [
      { name: "docs", url: "https://a.test", tools: "x" },
      { name: "docs", url: "https://a.test", tools: "x" },
      { name: "b", url: "http://b.test", tools: "x" },
      { name: "c", url: "https://c.test", tools: "" },
      { name: "Bad Name", url: "https://c.test", tools: "x" },
      { name: "", url: "", tools: "" },
    ]);
    expect(result).toEqual({
      ok: false,
      errors: {
        maxIterations: "Enter a number in the range shown.",
        maxCostUsd: "Enter a number in the range shown.",
        "mcpServers.1": "Another server has this name.",
        "mcpServers.2": "Enter an https:// address.",
        "mcpServers.3": "List at least one tool.",
        "mcpServers.4": expect.stringContaining("lowercase"),
        "mcpServers.5": "Enter a name.",
      },
    });
  });
});

describe("updateYaml", () => {
  const yml = `# Our settings
model: old # keep an eye on cost
triggers:
  specLabel: spec-me
allowedCommands:
  - npm test # fast
mcpServers:
  docs: { url: https://a.test/, tools: [x] }
`;

  it("changes only what changed and keeps comments", () => {
    const next = updateYaml(yml, {
      model: "new",
      allowedCommands: ["npm test"],
      maxCostUsd: 1,
      mcpServers: { wiki: { url: "https://b.test/", tools: ["y"] } },
    });
    expect(next).toContain("# Our settings\nmodel: new # keep an eye on cost\n");
    expect(next).toContain("  - npm test # fast\n");
    expect(parseRepoConfig(next)).toMatchObject({
      ok: true,
      config: {
        model: "new",
        maxCostUsd: 1,
        triggers: { specLabel: "ai:spec" },
        mcpServers: { wiki: { url: "https://b.test/", tools: ["y"] } },
      },
    });
    expect(next).not.toMatch(/triggers|docs/);
  });

  it("keeps settings the form doesn't show", () => {
    const steps = "prompts:\n  fix: Be quick\nsteps:\n  fix:\n    model: small # cheap\n    allowedCommands: []\n";
    expect(updateYaml(`model: old\n${steps}`, { model: "new" })).toBe(`model: new\n${steps}`);
  });

  it("starts a new file, and leaves an unchanged one alone", () => {
    expect(updateYaml("", { prompts: { spec: "Be brief" } })).toBe("prompts:\n  spec: Be brief\n");
    const same = { model: "old", triggers: { specLabel: "spec-me" }, allowedCommands: ["npm test"] };
    expect(updateYaml(yml, { ...same, mcpServers: { docs: { url: "https://a.test/", tools: ["x"] } } })).toBe(yml);
  });
});

describe("GitHub calls", () => {
  afterEach(() => vi.unstubAllGlobals());

  function fakeApi(answers: Record<string, [number, unknown]>) {
    const calls: { route: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      const route = `${init.method} ${url.replace("https://api.github.com/repos/acme/demo", "")}`;
      calls.push({ route, body: JSON.parse((init.body as string) ?? "{}") });
      const [status, data] = answers[route.replace(/\?.*/, "")] ?? [404, { message: "Not Found" }];
      return new Response(JSON.stringify(data), { status });
    });
    return calls;
  }
  const repo: [number, unknown] = [200, { full_name: "acme/demo", default_branch: "main" }];

  it("reads and writes text that isn't ASCII", async () => {
    const content = Buffer.from("héllo 🧭\n").toString("base64");
    const calls = fakeApi({
      "GET ": repo,
      "GET /contents/a.yml": [200, { content, sha: "s1" }],
      "PUT /contents/a.yml": [200, { content: { sha: "s2" }, commit: { html_url: "u" } }],
    });
    const demo = await openRepo("t", "acme/demo");
    expect(await demo.read("a.yml")).toEqual({ text: "héllo 🧭\n", sha: "s1" });
    expect(await demo.read("missing")).toBeNull();
    const saved = await demo.save("a.yml", "héllo 🧭\n", "s1", "m", false);
    expect(saved).toEqual({ sha: "s2", result: { message: "Saved to main", url: "u" } });
    expect(calls.at(-1)!.body).toEqual({ message: "m", sha: "s1", content, branch: "main" });
  });

  it("puts changes on a new branch for a pull request", async () => {
    const calls = fakeApi({
      "GET ": repo,
      "GET /git/ref/heads/main": [200, { object: { sha: "head" } }],
      "POST /git/refs": [201, {}],
      "DELETE /contents/a": [200, { commit: { html_url: "u" } }],
    });
    const { result } = await (await openRepo("t", "acme/demo")).remove("a", "s1", "m", true);
    const branch = calls.at(-1)!.body.branch as string;
    expect(calls.at(-2)!.body).toEqual({ ref: `refs/heads/${branch}`, sha: "head" });
    expect(result.url).toBe(`https://github.com/acme/demo/compare/main...${branch}?expand=1`);
  });

  it("explains a bad token", async () => {
    fakeApi({ "GET ": [401, { message: "Bad credentials" }] });
    await expect(openRepo("t", "acme/demo")).rejects.toThrow(/didn't accept this token/);
  });
});
