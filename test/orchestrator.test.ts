import { describe, expect, it, vi } from "vitest";
import { findSpec } from "../src/commands/build.js";
import { specCommand } from "../src/commands/spec.js";
import { SPEC_MARKER } from "../src/core/comments.js";
import type { IssueOrchestratorEvent } from "../src/core/events.js";
import { silentLogger } from "../src/core/logger.js";
import { handleEvent, type Runtime } from "../src/core/orchestrator.js";
import type { Comment, GitHubClient, Permission } from "../src/github/client.js";
import type { LlmProvider } from "../src/plugins/types.js";
import { localSandbox } from "../src/sandbox/local.js";
import { noopTracer } from "../src/tracing/noop.js";

function fakeGitHub(
  opts: { permission?: Permission; config?: string | null; oldConfig?: string; existing?: Comment[] } = {},
) {
  const comments: string[] = [];
  const files: Record<string, string> = { "README.md": "# Demo", "src/login.ts": "export {}" };
  const github: GitHubClient = {
    getIssue: async (_r, n) => ({ number: n, title: "Fix login", body: "Login breaks", author: "dana" }),
    createComment: async (_r, _n, body) => {
      comments.push(body);
      return { id: comments.length, url: "u" };
    },
    getPermission: async () => opts.permission ?? "write",
    getRepoInfo: async () => ({ defaultBranch: "main", cloneUrl: "https://example.test/acme/demo.git" }),
    listComments: async () => opts.existing ?? [],
    findPullRequest: async () => null,
    createPullRequest: async () => ({ number: 1, url: "u" }),
    getPullRequest: async (_r, n) => ({
      number: n,
      url: "u",
      title: "t",
      body: "",
      headRef: `issueorchestrator/${n}`,
      headSha: "abc",
      baseRef: "main",
      sameRepo: true,
      state: "open",
    }),
    listChangedFiles: async () => [],
    createReview: async () => {},
    replyToReviewComment: async () => {},
    getReviewComment: async () => ({ isBot: true, path: "", line: null, diffHunk: "", body: "" }),
    listOpenReviewComments: async () => [],
    acknowledge: async () => {},
    listCommitMessages: async () => null,
    listSubIssues: async () => [],
    createSubIssue: async (_r, _n, { body }) => ({ number: 1, body, closed: false }),
    getToken: async () => "token",
    listFiles: async () => [...Object.keys(files), ".env"],
    getFile: async (_r, path) => {
      if (path === ".orchestrator/config.yml") return opts.config ?? null;
      if (path === ".github/issueorchestrator.yml") return opts.oldConfig ?? null;
      return files[path] ?? null;
    },
  };
  return { github, comments };
}

const fakeLlm = (text = "## Goal\nFix it."): LlmProvider => ({
  name: "fake",
  generate: vi.fn(async (req) => ({
    text,
    toolCalls: [],
    model: req.model,
    stopReason: "end" as const,
    usage: { inputTokens: 1000, outputTokens: 200 },
  })),
});

function runtime(llm: LlmProvider = fakeLlm()): Runtime {
  return {
    commands: [specCommand],
    llm,
    defaultModel: "claude-sonnet-5-5",
    tracer: noopTracer,
    sandbox: localSandbox,
    tools: [],
    log: silentLogger,
  };
}

const labeled = (label = "ai:spec", isBot = false): IssueOrchestratorEvent => ({
  kind: "issue_labeled",
  repo: { owner: "acme", repo: "demo" },
  issueNumber: 5,
  label,
  actor: { login: "dana", isBot },
});

describe("handleEvent", () => {
  it("posts a spec when a collaborator adds ai:spec", async () => {
    const { github, comments } = fakeGitHub();
    const llm = fakeLlm();
    await handleEvent(runtime(llm), github, labeled());

    expect(comments).toHaveLength(1);
    expect(comments[0]).toContain("<!-- issueorchestrator:spec -->");
    expect(comments[0]).toContain("## Goal\nFix it.");
    expect(comments[0]).toContain("`/approve`");
    expect(comments[0]).toContain("~$0.0040"); // 1000 in * $2/M + 200 out * $10/M

    const first = vi.mocked(llm.generate).mock.calls[0]![0].messages[0]!;
    const prompt = first.role === "user" ? first.content : "";
    expect(prompt).toContain('<file path="src/login.ts">');
    expect(prompt).not.toContain(".env");
  });

  it("ignores other labels without calling the model", async () => {
    const { github, comments } = fakeGitHub();
    const llm = fakeLlm();
    await handleEvent(runtime(llm), github, labeled("bug"));
    expect(comments).toEqual([]);
    expect(llm.generate).not.toHaveBeenCalled();
  });

  it("ignores users without write access and bots", async () => {
    for (const [permission, isBot] of [
      ["read", false],
      ["none", false],
      ["admin", true],
    ] as const) {
      const { github, comments } = fakeGitHub({ permission });
      const llm = fakeLlm();
      await handleEvent(runtime(llm), github, labeled("ai:spec", isBot));
      expect(comments).toEqual([]);
      expect(llm.generate).not.toHaveBeenCalled();
    }
  });

  it("uses the repo's own trigger label and model", async () => {
    const { github, comments } = fakeGitHub({ config: "model: claude-opus-5-5\ntriggers:\n  specLabel: spec-me" });
    const llm = fakeLlm();
    await handleEvent(runtime(llm), github, labeled("spec-me"));
    expect(comments).toHaveLength(1);
    expect(vi.mocked(llm.generate).mock.calls[0]![0].model).toBe("claude-opus-5-5");
  });

  it("says when the output limit cut the spec off", async () => {
    const cutOff = (text: string): LlmProvider => ({
      name: "fake",
      generate: async ({ model }) => ({
        text,
        toolCalls: [],
        model,
        stopReason: "max_tokens",
        usage: { inputTokens: 1, outputTokens: 1 },
      }),
    });
    const { github, comments } = fakeGitHub();
    await handleEvent(runtime(cutOff("## Goal")), github, labeled());
    await handleEvent(runtime(cutOff("")), github, labeled());
    expect(comments[0]).toMatch(/## Goal[^]*This spec is cut off/);
    expect(comments[1]).toMatch(/couldn't finish `spec`[^]*maxOutputTokens/);
  });

  it("prefers the model set for the step", async () => {
    const { github } = fakeGitHub({ config: "model: shared\nsteps:\n  spec:\n    model: claude-haiku-5-5" });
    const llm = fakeLlm();
    await handleEvent(runtime(llm), github, labeled());
    expect(vi.mocked(llm.generate).mock.calls[0]![0].model).toBe("claude-haiku-5-5");
  });

  it("runs a step on its own provider", async () => {
    const other = fakeLlm();
    const llm = fakeLlm();
    const { github, comments } = fakeGitHub({
      config: "model: shared\nsteps:\n  spec: { provider: openai, model: gpt }",
    });
    const selectProvider = vi.fn(() => ({ llm: other }));
    await handleEvent({ ...runtime(llm), selectProvider }, github, labeled());
    expect(selectProvider).toHaveBeenCalledWith("openai");
    expect(vi.mocked(other.generate).mock.calls[0]![0].model).toBe("gpt");
    expect(llm.generate).not.toHaveBeenCalled();

    const failing = () => {
      throw new Error("There is no API key");
    };
    await handleEvent({ ...runtime(llm), selectProvider: failing }, github, labeled());
    expect(comments[1]).toMatch(/couldn't start `spec`[^]*There is no API key/);
  });

  it("asks for a model when the repo's provider has no default", async () => {
    const { github, comments } = fakeGitHub({ config: "provider: openai" });
    await handleEvent({ ...runtime(), selectProvider: () => ({ llm: fakeLlm() }) }, github, labeled());
    expect(comments[0]).toMatch(/Set a `model` for provider "openai"/);
  });

  it("explains an invalid config instead of running", async () => {
    const { github, comments } = fakeGitHub({ config: "maxIterations: 9999" });
    const llm = fakeLlm();
    await handleEvent(runtime(llm), github, labeled());
    expect(llm.generate).not.toHaveBeenCalled();
    expect(comments[0]).toMatch(/couldn't read `\.orchestrator\/config\.yml`[\s\S]*maxIterations/);
  });

  it("asks to move a config that is still in the old place, matching its own labels", async () => {
    const { github, comments } = fakeGitHub({ oldConfig: "triggers: { specLabel: spec-me }" });
    const llm = fakeLlm();
    await handleEvent(runtime(llm), github, labeled("spec-me"));
    expect(llm.generate).not.toHaveBeenCalled();
    expect(comments[0]).toMatch(/Rename `\.github\/issueorchestrator\.yml` to `\.orchestrator\/config\.yml`/);
  });

  it("reports a model failure as a comment", async () => {
    const { github, comments } = fakeGitHub();
    const llm: LlmProvider = { name: "x", generate: async () => Promise.reject(new Error("rate limited")) };
    await handleEvent(runtime(llm), github, labeled());
    expect(comments[0]).toMatch(/couldn't finish `spec`[\s\S]*rate limited/);
  });
});

describe("/revise", () => {
  const revise = (body: string, isPullRequest = false): IssueOrchestratorEvent => ({
    kind: "issue_comment",
    repo: { owner: "acme", repo: "demo" },
    issueNumber: 12,
    isPullRequest,
    commentId: 5,
    body,
    actor: { login: "dana", isBot: false },
  });
  const spec = (text: string, isBot = true): Comment => ({
    id: 1,
    author: "bot",
    isBot,
    body: `${SPEC_MARKER}\n### 🧭 IssueOrchestrator spec\n\n${text}\n\n---\nTo build this, comment...\n\n<sub>f</sub>`,
  });

  it("posts a new spec made from the latest one and the feedback", async () => {
    const { github, comments } = fakeGitHub({
      existing: [spec("Old plan"), spec("## Goal\nUse cookies.\n\n---\n\n## Risks\nNone"), spec("Planted", false)],
      config: "steps: { spec: { model: small } }",
    });
    const llm = fakeLlm("## Goal\nUse tokens.");
    await handleEvent(runtime(llm), github, revise("/revise use tokens\nnot cookies"));

    const request = vi.mocked(llm.generate).mock.calls[0]![0];
    const prompt = request.messages[0]!.role === "user" ? request.messages[0]!.content : "";
    expect(request.model).toBe("small");
    expect(prompt).toContain("Login breaks");
    expect(prompt).toContain("<spec>\n## Goal\nUse cookies.\n\n---\n\n## Risks\nNone\n</spec>");
    expect(prompt).toContain("<spec_feedback>\nuse tokens\nnot cookies\n</spec_feedback>");
    expect(prompt).not.toMatch(/Old plan|Planted/);

    expect(comments).toHaveLength(1);
    // `/approve` builds from this one.
    expect(findSpec([spec("Old plan"), { id: 2, author: "bot", isBot: true, body: comments[0]! }])).toBe(
      "## Goal\nUse tokens.",
    );
  });

  it("asks for a spec or for feedback instead of starting a run", async () => {
    for (const [existing, body, answer] of [
      [[], "/revise use tokens", /no spec to revise yet[^]*ai:spec/],
      [[spec("Plan")], "/revise", /what to change/],
    ] as const) {
      const { github, comments } = fakeGitHub({ existing: [...existing] });
      const llm = fakeLlm();
      await handleEvent(runtime(llm), github, revise(body));
      expect(comments).toEqual([expect.stringMatching(answer)]);
      expect(llm.generate).not.toHaveBeenCalled();
    }
  });

  it("ignores pull requests and other words", async () => {
    const { github, comments } = fakeGitHub({ existing: [spec("Plan")] });
    await handleEvent(runtime(), github, revise("/revise x", true));
    await handleEvent(runtime(), github, revise("/revised x"));
    expect(comments).toEqual([]);
  });
});
