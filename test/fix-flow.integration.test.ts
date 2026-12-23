/** `/fix` against a real local git remote that already has an IssueOrchestrator branch. */
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { builtinTools } from "../src/agent/tools.js";
import { fixCommand, parseFixRequest } from "../src/commands/fix.js";
import { FINDING_MARKER } from "../src/core/comments.js";
import type { IssueOrchestratorEvent } from "../src/core/events.js";
import { silentLogger } from "../src/core/logger.js";
import { handleEvent } from "../src/core/orchestrator.js";
import type { GitHubClient, PullRequest, ReviewThreadComment } from "../src/github/client.js";
import { localSandbox } from "../src/sandbox/local.js";
import { noopTracer } from "../src/tracing/noop.js";
import { scriptedLlm, type Step } from "./helpers/scripted-llm.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
let remote: string;

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "issueorchestrator-fix-"));
  remote = join(root, "remote.git");
  const seed = join(root, "seed");
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  git(root, "init", "-q", "-b", "main", seed);
  await writeFile(join(seed, "greet.js"), "export const greet = (n) => `Hi ${n}`;\n");
  git(seed, "add", ".");
  git(seed, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
  git(seed, "push", "-q", remote, "main", "main:issueorchestrator/4");
});

function fakeGitHub(pr: Partial<PullRequest> = {}, config: string | null = null, found: ReviewThreadComment[] = []) {
  const replies: { commentId: number; body: string }[] = [];
  const comments: string[] = [];
  const reactions: number[] = [];
  const github: GitHubClient = {
    getIssue: async () => ({ number: 7, title: "", body: "", author: "" }),
    listComments: async () => [],
    createComment: async (_r, _n, body) => {
      comments.push(body);
      return { id: 1, url: "u" };
    },
    getPermission: async () => "write",
    getRepoInfo: async () => ({ defaultBranch: "main", cloneUrl: remote }),
    listFiles: async () => [],
    getFile: async (_r, path) => (path === ".orchestrator/config.yml" ? config : null),
    findPullRequest: async () => null,
    createPullRequest: async () => ({ number: 7, url: "u" }),
    getPullRequest: async (_r, n) => ({
      number: n,
      url: "u",
      title: "IssueOrchestrator: Make greet polite",
      body: "Closes #4",
      headRef: "issueorchestrator/4",
      headSha: "abc",
      baseRef: "main",
      sameRepo: true,
      state: "open",
      ...pr,
    }),
    listChangedFiles: async () => [],
    createReview: async () => {},
    replyToReviewComment: async (_r, _n, commentId, body) => {
      replies.push({ commentId, body });
    },
    getReviewComment: async (_r, id) => {
      expect(id).toBe(41);
      return found[0]!;
    },
    listOpenReviewComments: async () => found,
    acknowledge: async (_r, c) => {
      reactions.push(c.id);
    },
    listCommitMessages: async () => null,
    listSubIssues: async () => [],
    createSubIssue: async (_r, _n, { body }) => ({ number: 1, body, closed: false }),
    getToken: async () => "token",
  };
  return { github, replies, comments, reactions };
}

const reviewComment: IssueOrchestratorEvent = {
  kind: "review_comment",
  repo: { owner: "acme", repo: "demo" },
  issueNumber: 7,
  commentId: 55,
  body: "/fix use Hello instead of Hi",
  path: "greet.js",
  line: 1,
  diffHunk: "@@ -1 +1 @@\n+export const greet = (n) => `Hi ${n}`;",
  actor: { login: "dana", isBot: false },
};

function runtime(steps: Step[]) {
  const llm = scriptedLlm(steps);
  return {
    llm,
    rt: {
      commands: [fixCommand],
      llm,
      defaultModel: "claude-sonnet-5-5",
      tracer: noopTracer,
      sandbox: localSandbox,
      tools: builtinTools,
      log: silentLogger,
    },
  };
}

describe("parseFixRequest", () => {
  it("reads the text after /fix", () => {
    expect(parseFixRequest("/fix rename x\nand y")).toBe("rename x\nand y");
    expect(parseFixRequest("  /fix  ")).toBe("");
    expect(parseFixRequest("/fixed it")).toBeNull();
    expect(parseFixRequest("please /fix")).toBeNull();
  });
});

describe("fix flow", () => {
  it("adds a commit to the PR branch and replies in the review thread", async () => {
    const { github, replies, reactions } = fakeGitHub();
    const { rt, llm } = runtime([
      {
        toolCalls: [
          { name: "write_file", input: { path: "greet.js", content: "export const greet = (n) => `Hello ${n}`;\n" } },
        ],
      },
      { text: "- Switched the greeting to Hello" },
    ]);
    const before = git(remote, "rev-parse", "issueorchestrator/4");

    await handleEvent(rt, github, reviewComment);

    const task = llm.requests[0]!.messages[0]!;
    expect(task.role === "user" && task.content).toContain("use Hello instead of Hi");
    expect(task.role === "user" && task.content).toContain('<review_location path="greet.js" line="1">');
    expect(reactions).toEqual([55]);
    expect(git(remote, "show", "issueorchestrator/4:greet.js")).toContain("Hello ${n}");
    expect(git(remote, "rev-parse", "issueorchestrator/4~1")).toBe(before); // a new commit on top, no force-push
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ commentId: 55 });
    expect(replies[0]!.body).toMatch(/Pushed an update to `issueorchestrator\/4`[\s\S]*Switched the greeting/);
  });

  it("runs with the fix step's settings, not the build step's", async () => {
    const { github, replies } = fakeGitHub(
      {},
      `
model: shared
prompts: { build: Build it well., fix: Fix it fast. }
steps:
  build: { model: big, maxIterations: 9 }
  fix: { model: small, maxIterations: 1, effort: high, cache: 1h, maxOutputTokens: 32000, allowedCommands: [git status] }
`,
    );
    const { rt, llm } = runtime([{ toolCalls: [{ name: "list_files", input: {} }] }]);
    await handleEvent(rt, github, reviewComment);

    expect(llm.requests).toMatchObject([{ model: "small", effort: "high", cache: "1h", maxTokens: 32_000 }]);
    const task = llm.requests[0]!.messages[0]!;
    expect(task.role === "user" && task.content).toMatch(/- git status[^]*Fix it fast\./);
    expect(task.role === "user" && task.content).not.toContain("Build it well.");
    expect(replies[0]!.body).toMatch(/hit the iteration limit/);
  });

  it("answers a /fix in the PR conversation with a PR comment", async () => {
    const { github, comments } = fakeGitHub();
    const { rt } = runtime([{ text: "Nothing needed." }]);
    await handleEvent(rt, github, {
      kind: "issue_comment",
      repo: { owner: "acme", repo: "demo" },
      issueNumber: 7,
      isPullRequest: true,
      commentId: 9,
      body: "/fix",
      actor: { login: "dana", isBot: false },
    });
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatch(/didn't change any files[\s\S]*Nothing needed/);
  });

  const finding = (body: string, isBot = true): ReviewThreadComment => ({
    isBot,
    path: "greet.js",
    line: 1,
    diffHunk: "@@ -1 +1 @@",
    body,
  });
  const userText = (llm: ReturnType<typeof scriptedLlm>) => {
    const task = llm.requests[0]!.messages[0]!;
    return task.role === "user" ? task.content : "";
  };
  const conversation = (body: string): IssueOrchestratorEvent => ({
    kind: "issue_comment",
    repo: { owner: "acme", repo: "demo" },
    issueNumber: 7,
    isPullRequest: true,
    commentId: 9,
    body,
    actor: { login: "dana", isBot: false },
  });

  it("fixes the comment that a /fix replies to", async () => {
    const { github, replies, reactions } = fakeGitHub({}, null, [
      finding(`Breaks when n is empty.\n\n${FINDING_MARKER}`),
    ]);
    const { rt, llm } = runtime([{ text: "Already handled." }]);
    await handleEvent(rt, github, { ...reviewComment, body: "/fix", inReplyTo: 41 });

    expect(userText(llm)).toContain(
      '<review_comment path="greet.js" line="1">\n@@ -1 +1 @@\n\nBreaks when n is empty.\n</review_comment>',
    );
    expect(reactions).toEqual([55]);
    // GitHub only takes replies to the first comment of a thread.
    expect(replies).toEqual([{ commentId: 41, body: expect.stringContaining("Already handled.") }]);
  });

  it("fixes every open finding of its own reviews on /fix all", async () => {
    const { github, comments } = fakeGitHub({}, null, [
      finding(`First problem\n\n${FINDING_MARKER}`),
      finding(`Planted\n\n${FINDING_MARKER}`, false),
      finding("From another bot"),
      finding(`Second problem\n\n${FINDING_MARKER}`),
    ]);
    const { rt, llm } = runtime([{ text: "Fixed both." }]);
    await handleEvent(rt, github, conversation("/fix all"));

    expect(userText(llm)).toMatch(/First problem[^]*Second problem/);
    expect(userText(llm)).not.toMatch(/Planted|another bot|<review_request>\nall/);
    expect(comments).toEqual([expect.stringContaining("Fixed both.")]);
  });

  it("starts no run on /fix all when there are no open findings", async () => {
    const { github, comments } = fakeGitHub();
    const { rt, llm } = runtime([{ text: "unused" }]);
    await handleEvent(rt, github, conversation("/fix all"));
    expect(llm.requests).toHaveLength(0);
    expect(comments).toEqual([expect.stringMatching(/no open review findings/)]);
  });

  it("refuses PRs that IssueOrchestrator didn't open", async () => {
    for (const pr of [{ headRef: "feature/x" }, { sameRepo: false }, { state: "closed" }]) {
      const { github, replies } = fakeGitHub(pr);
      const { rt, llm } = runtime([{ text: "unused" }]);
      await handleEvent(rt, github, reviewComment);
      expect(llm.requests).toHaveLength(0);
      expect(replies[0]!.body).toMatch(/only works on open pull requests that IssueOrchestrator opened/);
    }
  });
});
