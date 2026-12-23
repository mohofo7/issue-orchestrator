/** `/review` and automatic reviews against a real local git remote that serves a pull request ref. */
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { builtinTools } from "../src/agent/tools.js";
import { buildCommand } from "../src/commands/build.js";
import { parseReviewRequest, reviewCommand } from "../src/commands/review.js";
import { FINDING_MARKER } from "../src/core/comments.js";
import { numberPatch } from "../src/core/diff.js";
import type { IssueOrchestratorEvent } from "../src/core/events.js";
import { silentLogger } from "../src/core/logger.js";
import { handleEvent, type Runtime } from "../src/core/orchestrator.js";
import { createGitHubClient, type GitHubClient, type Permission } from "../src/github/client.js";
import { localSandbox } from "../src/sandbox/local.js";
import { noopTracer } from "../src/tracing/noop.js";
import { parseMcpCredentials } from "../src/config/mcp-credentials.js";
import { startMcpServer } from "./helpers/mcp-server.js";
import { scriptedLlm, type Step } from "./helpers/scripted-llm.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const patch =
  "@@ -1 +1,2 @@\n-export const greet = (n) => `Hi ${n}`;\n+export const greet = (n) =>\n+  `Hi ${n.name}`;";
let remote: string;

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "issueorchestrator-review-"));
  remote = join(root, "remote.git");
  const seed = join(root, "seed");
  const commit = () => {
    git(seed, "add", ".");
    git(seed, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "c");
  };
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  git(root, "init", "-q", "-b", "main", seed);
  await writeFile(join(seed, "greet.js"), "export const greet = (n) => `Hi ${n}`;\n");
  commit();
  git(seed, "push", "-q", remote, "main");
  await writeFile(join(seed, "greet.js"), "export const greet = (n) =>\n  `Hi ${n.name}`;\n");
  commit();
  git(seed, "push", "-q", remote, "HEAD:refs/pull/7/head"); // the only ref a fork's code has in the base repo
});

function fakeGitHub(opts: { config?: string; permission?: Permission; state?: string; ownPr?: boolean } = {}) {
  const comments: string[] = [];
  const reviews: { prNumber: number; review: Parameters<GitHubClient["createReview"]>[2] }[] = [];
  const reactions: number[] = [];
  const github: GitHubClient = {
    getIssue: async (_r, n) => ({ number: n, title: "Greet", body: "", author: "dana" }),
    listComments: async () => [],
    createComment: async (_r, _n, body) => {
      comments.push(body);
      return { id: 1, url: "u" };
    },
    getPermission: async () => opts.permission ?? "write",
    getRepoInfo: async () => ({ defaultBranch: "main", cloneUrl: remote }),
    listFiles: async () => [],
    getFile: async (_r, path) => (path === ".orchestrator/config.yml" ? (opts.config ?? null) : null),
    findPullRequest: async () => null,
    createPullRequest: async () => ({ number: 7, url: "u" }),
    getPullRequest: async (_r, n) => ({
      number: n,
      url: "u",
      title: "Greet by name",
      body: "",
      headRef: opts.ownPr ? "issueorchestrator/4" : "patch-1",
      headSha: "abc",
      baseRef: "main",
      sameRepo: opts.ownPr ?? false,
      state: opts.state ?? "open",
    }),
    listChangedFiles: async () => [
      { path: "greet.js", status: "modified", patch },
      { path: ".env", status: "added", patch: "@@ -0,0 +1 @@\n+TOKEN=hunter2" },
    ],
    createReview: async (_r, prNumber, review) => {
      reviews.push({ prNumber, review });
    },
    replyToReviewComment: async () => {},
    getReviewComment: async () => ({ isBot: true, path: "", line: null, diffHunk: "", body: "" }),
    listOpenReviewComments: async () => [],
    acknowledge: async (_r, c) => {
      reactions.push(c.id);
    },
    listCommitMessages: async () => null,
    listSubIssues: async () => [],
    createSubIssue: async (_r, _n, { body }) => ({ number: 1, body, closed: false }),
    getToken: async () => "token",
  };
  return { github, comments, reviews, reactions };
}

const repo = { owner: "acme", repo: "demo" };
const actor = { login: "dana", isBot: false };
const comment = (body: string): IssueOrchestratorEvent => ({
  kind: "issue_comment",
  repo,
  issueNumber: 7,
  isPullRequest: true,
  commentId: 9,
  body,
  actor,
});
const opened: IssueOrchestratorEvent = { kind: "pull_request_opened", repo, issueNumber: 7, actor };

function runtime(steps: Step[]) {
  const llm = scriptedLlm(steps);
  const rt: Runtime = {
    commands: [buildCommand, reviewCommand],
    llm,
    defaultModel: "claude-sonnet-5-5",
    tracer: noopTracer,
    sandbox: localSandbox,
    tools: builtinTools,
    log: silentLogger,
  };
  return { rt, llm };
}

it("reads the text after /review", () => {
  expect(parseReviewRequest("/review check the tests\nplease")).toBe("check the tests\nplease");
  expect(parseReviewRequest(" /review ")).toBe("");
  expect(parseReviewRequest("/reviewed")).toBeNull();
  expect(parseReviewRequest("please /review")).toBeNull();
});

it("numbers the new side of a patch across hunks", () => {
  const { text, lines } = numberPatch(
    "@@ -1,2 +1,2 @@\n a\n-b\n+c\n@@ -9 +20,2 @@ fn\n z\n+y\n\\ No newline at end of file",
  );
  expect([...lines]).toEqual([1, 2, 20, 21]);
  expect(text).toContain("   2 +c\n");
  expect(text).toContain("     -b\n");
});

it("posts reviews that only comment, on the new side of the diff", async () => {
  const calls: unknown[] = [];
  const octokit = {
    request: async (route: string, params?: Record<string, unknown>) => {
      calls.push([route, params]);
      return { data: {} };
    },
  };
  await createGitHubClient(octokit, async () => "").createReview({ owner: "acme", repo: "demo" }, 7, {
    commitSha: "abc",
    body: "b",
    comments: [{ path: "a.ts", line: 3, body: "c" }],
  });
  expect(calls).toEqual([
    [
      "POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews",
      expect.objectContaining({
        event: "COMMENT",
        commit_id: "abc",
        comments: [{ path: "a.ts", line: 3, side: "RIGHT", body: "c" }],
      }),
    ],
  ]);
});

it("reads one review comment, and the first comment of every unresolved thread", async () => {
  const thread = (isResolved: boolean, body: string, type = "Bot") => ({
    isResolved,
    comments: { nodes: [{ author: { __typename: type }, path: "a.ts", line: null, diffHunk: "@@", body }] },
  });
  const nodes = [thread(false, "open"), thread(true, "resolved"), thread(false, "human", "User")];
  const calls: unknown[] = [];
  const github = createGitHubClient(
    {
      request: async (route, params) => {
        calls.push([route, params]);
        return route === "POST /graphql"
          ? { data: { data: { repository: { pullRequest: { reviewThreads: { nodes } } } } } }
          : { data: { path: "b.ts", line: 3, diff_hunk: "@@ b", body: "Off by one", user: { type: "Bot" } } };
      },
    },
    async () => "",
  );
  const repo = { owner: "acme", repo: "demo" };
  expect(await github.getReviewComment(repo, 41)).toEqual({
    isBot: true,
    path: "b.ts",
    line: 3,
    diffHunk: "@@ b",
    body: "Off by one",
  });
  expect(await github.listOpenReviewComments(repo, 7)).toEqual([
    { isBot: true, path: "a.ts", line: null, diffHunk: "@@", body: "open" },
    { isBot: false, path: "a.ts", line: null, diffHunk: "@@", body: "human" },
  ]);
  expect(calls).toEqual([
    ["GET /repos/{owner}/{repo}/pulls/comments/{comment_id}", { ...repo, comment_id: 41 }],
    ["POST /graphql", { query: expect.stringContaining("reviewThreads"), variables: { ...repo, number: 7 } }],
  ]);
});

it("reports a GraphQL error instead of finding no comments", async () => {
  const github = createGitHubClient(
    { request: async () => ({ data: { data: null, errors: [{ message: "Resource not accessible" }] } }) },
    async () => "",
  );
  await expect(github.listOpenReviewComments({ owner: "acme", repo: "demo" }, 7)).rejects.toThrow(
    "Resource not accessible",
  );
});

describe("review flow", () => {
  it("reviews the PR's code with read-only tools and comments on lines of the diff", async () => {
    const { github, reviews, reactions, comments } = fakeGitHub({
      config: "steps: { review: { model: reviewer, effort: high } }\nprompts: { review: Mind the types. }",
    });
    const { rt, llm } = runtime([
      {
        toolCalls: [
          { name: "read_file", input: { path: "greet.js" } },
          { name: "add_comment", input: { path: "greet.js", line: 2, body: "Callers pass a string." } },
          { name: "add_comment", input: { path: "greet.js", line: 40, body: "Not in the diff" } },
          { name: "write_file", input: { path: "greet.js", content: "x" } },
          { name: "run_command", input: { command: "npm test" } },
        ],
      },
      { text: "Breaks callers that pass a string." },
    ]);
    await handleEvent(rt, github, comment("/review look at callers"));

    expect(comments).toEqual([]);
    expect(reactions).toEqual([9]);
    expect(llm.requests[0]).toMatchObject({ model: "reviewer", effort: "high", cache: "5m" });
    expect(llm.requests[0]!.tools!.map((t) => t.name).sort()).toEqual([
      "add_comment",
      "list_files",
      "read_file",
      "search",
    ]);
    const task = llm.requests[0]!.messages[0]!;
    const prompt = task.role === "user" ? task.content : "";
    expect(prompt).toContain("   2 +  `Hi ${n.name}`;");
    expect(prompt).toMatch(/look at callers[^]*Mind the types\./);
    expect(prompt).not.toContain("hunter2");

    const last = llm.requests[1]!.messages.at(-1)!;
    expect(last.role === "tool" && last.results.map((r) => [r.isError, r.content])).toEqual([
      [false, expect.stringContaining("n.name")], // the PR's version, not main's
      [false, "Comment added."],
      [true, expect.stringContaining("not in the diff")],
      [true, expect.stringContaining("Unknown tool")],
      [true, expect.stringContaining("Unknown tool")],
    ]);
    expect(reviews).toHaveLength(1);
    expect(reviews[0]).toMatchObject({
      prNumber: 7,
      review: {
        commitSha: "abc",
        comments: [{ path: "greet.js", line: 2, body: `Callers pass a string.\n\n${FINDING_MARKER}` }],
      },
    });
    expect(reviews[0]!.review.body).toContain("Breaks callers that pass a string.");
  });

  it("uses MCP servers only when the review step names them, and only the tools it lists", async () => {
    const mcp = await startMcpServer("t");
    try {
      const servers = `mcpServers: { docs: { url: "${mcp.url}", tools: [docs.lookup] } }\n`;
      for (const [steps, expected] of [
        ["", ["read_file", "list_files", "search", "add_comment"]],
        [
          "steps: { review: { mcpServers: [docs], tools: [search] } }",
          ["search", "add_comment", "mcp__docs__docs_lookup"],
        ],
      ] as const) {
        const { github, reviews } = fakeGitHub({ config: servers + steps });
        const { rt, llm } = runtime([{ text: "Looks good." }]);
        const mcpCredentials = parseMcpCredentials(`${mcp.url} Authorization: Bearer t`);
        await handleEvent({ ...rt, mcpCredentials }, github, comment("/review"));
        expect(reviews).toHaveLength(1);
        expect(llm.requests[0]!.tools!.map((t) => t.name).sort()).toEqual([...expected].sort());
      }
    } finally {
      await mcp.close();
    }
  });

  it("reviews new PRs only when autoReview is on and the author has write access", async () => {
    const on = "triggers: { autoReview: true }";
    for (const [opts, count] of [
      [{}, 0],
      [{ config: on }, 1],
      [{ config: on, permission: "read" }, 0],
    ] as const) {
      const { github, reviews } = fakeGitHub(opts);
      const { rt } = runtime([{ text: "Looks good." }]);
      await handleEvent(rt, github, opened);
      expect(reviews).toHaveLength(count);
    }
  });

  it("reviews the PR a build just opened when autoReview is on", async () => {
    const steps: Step[] = [
      { toolCalls: [{ name: "write_file", input: { path: "a.js", content: "1\n" } }] },
      { text: "Added a.js" },
      { text: "Looks good." },
    ];
    const approve = { ...comment("/approve"), issueNumber: 4, isPullRequest: false } as IssueOrchestratorEvent;
    const auto = fakeGitHub({ config: "triggers: { autoReview: true }" });
    await handleEvent(runtime(steps).rt, auto.github, approve);
    expect(auto.comments.at(-1)).toContain("Opened draft PR #7");
    expect(auto.reviews).toMatchObject([{ prNumber: 7, review: { body: expect.stringContaining("Looks good.") } }]);
  });

  it("suggests /fix only where it works", async () => {
    for (const ownPr of [true, false]) {
      const { github, reviews } = fakeGitHub({ ownPr });
      const { rt } = runtime([
        { toolCalls: [{ name: "add_comment", input: { path: "greet.js", line: 2, body: "Bug." } }] },
        { text: "One bug." },
      ]);
      await handleEvent(rt, github, comment("/review"));
      expect(reviews[0]!.review.body.includes("`/fix all`")).toBe(ownPr);
    }
  });

  it("refuses closed PRs, and ignores /review from people without write access", async () => {
    const closed = fakeGitHub({ state: "closed" });
    const { rt, llm } = runtime([{ text: "unused" }]);
    await handleEvent(rt, closed.github, comment("/review"));
    expect(closed.comments[0]).toMatch(/only works on open pull requests/);

    const outsider = fakeGitHub({ permission: "read" });
    await handleEvent(rt, outsider.github, comment("/review"));
    expect(outsider.comments).toEqual([]);
    expect(llm.requests).toHaveLength(0);
  });
});
