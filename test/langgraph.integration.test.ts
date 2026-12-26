/** `/autofix`, the LangGraph loop, against a real local git remote with a pull request ref. */
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { appConfigSchema } from "../src/config/app-config.js";
import { silentLogger } from "../src/core/logger.js";
import { handleEvent } from "../src/core/orchestrator.js";
import type { GitHubClient, Permission, PullRequest } from "../src/github/client.js";
import { createRuntime } from "../src/runtime.js";
import { scriptedLlm, type Step } from "./helpers/scripted-llm.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const branch = "issueorchestrator/4";
let remote: string;

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "issueorchestrator-autofix-"));
  remote = join(root, "remote.git");
  const seed = join(root, "seed");
  const commit = async (code: string) => {
    await writeFile(join(seed, "greet.js"), code);
    git(seed, "add", ".");
    git(seed, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "c");
  };
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  git(root, "init", "-q", "-b", "main", seed);
  await commit("v0\n");
  git(seed, "push", "-q", remote, "main");
  await commit("v1\n");
  git(seed, "push", "-q", remote, `HEAD:${branch}`, "HEAD:refs/pull/7/head");
});

function fakeGitHub(
  opts: { config?: string; permission?: Permission; pr?: Partial<PullRequest>; stale?: number } = {},
) {
  const comments: string[] = [];
  const reviews: Parameters<GitHubClient["createReview"]>[2][] = [];
  let stale = opts.stale ?? 0;
  const unused = async () => {
    throw new Error("not expected in this flow");
  };
  const github: GitHubClient = {
    createComment: async (_r, _n, body) => {
      comments.push(body);
      return { id: 1, url: "u" };
    },
    getPermission: async () => opts.permission ?? "write",
    getRepoInfo: async () => ({ defaultBranch: "main", cloneUrl: remote }),
    listFiles: async () => [],
    getFile: async (_r, path) => (path === ".orchestrator/config.yml" ? (opts.config ?? null) : null),
    async getPullRequest(_r, number) {
      // GitHub moves the pull request to a new commit a moment after the push.
      const shown = git(remote, "rev-parse", "refs/pull/7/head");
      const pushed = git(remote, "rev-parse", branch);
      if (shown !== pushed && stale-- <= 0) git(remote, "update-ref", "refs/pull/7/head", pushed);
      return {
        number,
        url: "u",
        title: "Greet",
        body: "Closes #4",
        headRef: branch,
        headSha: git(remote, "rev-parse", "refs/pull/7/head"),
        baseRef: "main",
        sameRepo: true,
        state: "open",
        ...opts.pr,
      };
    },
    listChangedFiles: async () => [
      {
        path: "greet.js",
        status: "modified",
        patch: git(remote, "diff", "main", "refs/pull/7/head").replace(/^[^]*?(?=@@)/, ""),
      },
    ],
    createReview: async (_r, _n, review) => void reviews.push(review),
    acknowledge: async () => {},
    getToken: async () => "token",
    getIssue: unused,
    listComments: unused,
    findPullRequest: unused,
    createPullRequest: unused,
    replyToReviewComment: unused,
    getReviewComment: unused,
    listOpenReviewComments: unused,
    listCommitMessages: unused,
    listSubIssues: unused,
    createSubIssue: unused,
  };
  return { github, comments, reviews };
}

const finds = (body: string): Step[] => [
  { toolCalls: [{ name: "add_comment", input: { path: "greet.js", line: 1, body } }] },
  { text: "One problem." },
];
const clean: Step[] = [{ text: "Looks right." }];
const writes = (content: string): Step[] => [
  { toolCalls: [{ name: "write_file", input: { path: "greet.js", content } }] },
  { text: `Wrote ${content.trim()}.` },
];

async function autofix(steps: Step[], opts: Parameters<typeof fakeGitHub>[0] = {}, plugins = ["langgraph"]) {
  const fake = fakeGitHub(opts);
  const llm = scriptedLlm(steps);
  const runtime = await createRuntime(appConfigSchema.parse({ apiKey: "k", plugins }), silentLogger);
  await handleEvent({ ...runtime, llm }, fake.github, {
    kind: "issue_comment",
    repo: { owner: "acme", repo: "demo" },
    issueNumber: 7,
    isPullRequest: true,
    commentId: 9,
    body: "/autofix",
    actor: { login: "dana", isBot: false },
  });
  const prompts = llm.requests.map(({ messages: [task] }) => (task?.role === "user" ? task.content : ""));
  return { ...fake, llm, prompts, code: git(remote, "show", `${branch}:greet.js`) };
}

describe("/autofix", () => {
  it("reviews, fixes and reviews the new code until there are no findings", async () => {
    const { comments, reviews, llm, prompts, code } = await autofix(
      [...finds("v1 is wrong"), ...writes("v2\n"), ...clean],
      {
        config: "allowedCommands: [git status]\nsteps: { review: { model: reviewer }, fix: { model: fixer } }",
        stale: 1,
      },
    );

    expect(llm.requests.map((r) => r.model)).toEqual(["reviewer", "reviewer", "fixer", "fixer", "reviewer"]);
    expect(prompts[2]).toMatch(/<review_comment path="greet.js" line="1">\s+v1 is wrong\n<\/review_comment>/);
    expect(prompts[4]).toContain("+v2"); // not the old diff that GitHub still showed right after the push
    expect(code).toBe("v2");
    expect(reviews.map((r) => r.comments.length)).toEqual([1, 0]);
    expect(reviews[1]!.commitSha).toBe(git(remote, "rev-parse", branch));
    expect(comments).toHaveLength(1);
    expect(comments[0]).toMatch(
      /✅ The last review has no findings\.[^]*Review 1:\*\* 1 finding\n[^]*Fix 1:[^]*Wrote v2\.[^]*Review 2:\*\* 0 findings[^]*✅ `git status`/,
    );
    expect(comments[0]).toContain("model `reviewer`, `fixer` · 500 in / 50 out tokens"); // all five calls
  });

  it("stops after three rounds of fixes", async () => {
    const steps = [1, 2, 3].flatMap((n) => [...finds(`problem ${n}`), ...writes(`v${n + 1}\n`)]);
    const { comments, reviews, code } = await autofix([...steps, ...finds("problem 4")]);
    expect(reviews).toHaveLength(4);
    expect(code).toBe("v4");
    expect(comments).toEqual([expect.stringMatching(/Stopped after 3 rounds of fixes.*still has 1 finding\./)]);
  });

  it("stops when a fix changes nothing", async () => {
    const { comments, reviews } = await autofix([...finds("not a problem"), { text: "This is on purpose." }]);
    expect(reviews).toHaveLength(1);
    expect(comments).toEqual([expect.stringMatching(/last fix changed no files[^]*This is on purpose\./)]);
  });

  it("doesn't call a review that hit a limit clean", async () => {
    const { comments, llm } = await autofix([{ toolCalls: [{ name: "list_files", input: {} }] }], {
      config: "steps: { review: { maxIterations: 1 } }",
    });
    expect(llm.requests).toHaveLength(1);
    expect(comments).toEqual([expect.stringMatching(/last review hit a limit/)]);
  });

  it("applies the cost and token limits to the whole loop", async () => {
    // $1.60 for the first review, at $2 per million input tokens.
    const expensive = finds("v1 is wrong").map((step) => ({ ...step, usage: [400_000, 0] as [number, number] }));
    const [write] = writes("v2\n");
    const { comments, llm, code } = await autofix([...expensive, { ...write, usage: [300_000, 0] }], {
      config: "maxCostUsd: 2\nmaxTokensPerRun: 5000000",
    });
    expect(llm.requests).toHaveLength(3); // the fix alone is under $2, but not together with the review
    expect(code).toBe("v1");
    expect(comments).toEqual([expect.stringMatching(/hit the cost limit/)]);

    const tokens = await autofix(expensive, { config: "maxCostUsd: 50\nmaxTokensPerRun: 800000" });
    expect(tokens.llm.requests).toHaveLength(2);
    expect(tokens.comments).toEqual([expect.stringMatching(/cost or token limit, with 1 finding left/)]);
  });

  it("runs only on IssueOrchestrator's own open PRs, for people with write access, with the plugin on", async () => {
    for (const pr of [{ headRef: "feature/x" }, { sameRepo: false }, { state: "closed" }]) {
      const { comments, llm } = await autofix(clean, { pr });
      expect(llm.requests).toHaveLength(0);
      expect(comments).toEqual([expect.stringMatching(/only works on open pull requests that IssueOrchestrator/)]);
    }
    for (const result of [await autofix(clean, { permission: "read" }), await autofix(clean, {}, [])]) {
      expect(result.llm.requests).toHaveLength(0);
      expect(result.comments).toEqual([]);
    }
  });
});
