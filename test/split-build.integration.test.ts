/** `/approve all` builds every part of a split on one branch, against a real local git remote. */
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { builtinTools } from "../src/agent/tools.js";
import { buildCommand, isApproveAll } from "../src/commands/build.js";
import { SPLIT_MARKER } from "../src/core/comments.js";
import { silentLogger } from "../src/core/logger.js";
import { handleEvent } from "../src/core/orchestrator.js";
import { subIssueMarker } from "../src/core/split.js";
import { createGitHubClient, type GitHubClient, type SubIssue } from "../src/github/client.js";
import { localSandbox } from "../src/sandbox/local.js";
import { noopTracer } from "../src/tracing/noop.js";
import { scriptedLlm, type Step } from "./helpers/scripted-llm.js";

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const branch = "issueorchestrator/4";
let remote: string;

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "issueorchestrator-split-"));
  remote = join(root, "remote.git");
  const seed = join(root, "seed");
  git(root, "init", "-q", "--bare", "-b", "main", remote);
  git(root, "init", "-q", "-b", "main", seed);
  await writeFile(join(seed, "README.md"), "# Demo\n");
  git(seed, "add", ".");
  git(seed, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "-m", "init");
  git(seed, "push", "-q", remote, "main");
});

const proposal = [
  SPLIT_MARKER,
  "### ✂️ IssueOrchestrator split: 3 smaller issues",
  ...["Sign up", "Log in", "Reset"].map((title, i) => `\n### ${i + 1}. ${title}\n\nDo ${title}.`),
  "\n---\nfooter",
].join("\n");

const messages = () =>
  git(remote, "log", "--format=%B%x00", `main..${branch}`)
    .split("\0")
    .map((m) => m.trim())
    .filter(Boolean);
const files = () => git(remote, "ls-tree", "--name-only", branch).split("\n");

function setup(steps: Step[], config = "allowedCommands: ['git status --short']") {
  const posted: string[] = [];
  const prs: { body: string; head: string; draft: boolean }[] = [];
  const subIssues: SubIssue[] = [];
  const unused = () => Promise.reject(new Error("not expected"));
  const github: GitHubClient = {
    getIssue: async (_r, n) => ({ number: n, title: "Add accounts", body: "Everything", author: "dana" }),
    listComments: async () => [{ id: 100, author: "bot", isBot: true, body: proposal }],
    createComment: async (_r, _n, body) => {
      posted.push(body);
      return { id: 1, url: "u" };
    },
    getPermission: async () => "write",
    getRepoInfo: async () => ({ defaultBranch: "main", cloneUrl: remote }),
    listFiles: async () => [],
    getFile: async (_r, path) => (path === ".orchestrator/config.yml" ? config : null),
    listSubIssues: async () => subIssues,
    createSubIssue: unused,
    listCommitMessages: async (_r, name) => (git(remote, "branch", "--list", name) ? messages() : null),
    findPullRequest: async () => (prs.length ? { number: 9, url: "u9" } : null),
    createPullRequest: async (_r, pr) => {
      prs.push(pr);
      return { number: 9, url: "u9" };
    },
    getPullRequest: unused,
    listChangedFiles: unused,
    createReview: unused,
    replyToReviewComment: unused,
    getReviewComment: unused,
    listOpenReviewComments: unused,
    acknowledge: unused,
    getToken: async () => "token",
  };
  const llm = scriptedLlm(steps);
  const approve = async (body = "/approve all") => {
    await handleEvent(
      {
        commands: [buildCommand],
        llm,
        defaultModel: "claude-sonnet-5-5",
        tracer: noopTracer,
        sandbox: localSandbox,
        tools: builtinTools,
        log: silentLogger,
      },
      github,
      {
        kind: "issue_comment",
        repo: { owner: "acme", repo: "demo" },
        issueNumber: 4,
        isPullRequest: false,
        commentId: 1,
        body,
        actor: { login: "dana", isBot: false },
      },
    );
    return posted.at(-1) ?? "";
  };
  return { github, posted, prs, subIssues, llm, approve };
}

const write = (path: string): Step => ({ toolCalls: [{ name: "write_file", input: { path, content: `${path}\n` } }] });

it("only takes `all` on its own", () => {
  expect(isApproveAll("/approve all")).toBe(true);
  expect(isApproveAll(" /approve  ALL \nthanks")).toBe(true);
  expect(isApproveAll("/approve")).toBe(false);
  expect(isApproveAll("/approve all looks good")).toBe(false);
});

it("builds every part in order, with a commit each, and opens one draft PR", async () => {
  const { prs, posted, llm, approve } = setup([
    write("signup.js"),
    { text: "- added sign-up" },
    { toolCalls: [{ name: "read_file", input: { path: "signup.js" } }] },
    write("login.js"),
    { text: "- added log-in" },
    write("reset.js"),
    { text: "- added reset" },
  ]);
  const last = await approve();

  expect(posted[0]).toContain("all 3 parts");
  expect(last).toContain("draft PR #9");
  expect(last).toContain("700 in / 70 out tokens"); // seven calls, over all parts
  expect(messages().map((m) => m.split("\n")[0])).toEqual([
    "IssueOrchestrator: Reset (#4, part 3 of 3)",
    "IssueOrchestrator: Log in (#4, part 2 of 3)",
    "IssueOrchestrator: Sign up (#4, part 1 of 3)",
  ]);
  expect(files()).toEqual(["README.md", "login.js", "reset.js", "signup.js"]);

  // The second part sees only its own issue, and the first part's code.
  expect(llm.requests[2]!.messages[0]).toMatchObject({
    content: expect.stringMatching(/Do Log in\.[^]*part 2 of 3[^]*1\. Sign up/),
  });
  expect(llm.requests[3]!.messages.at(-1)).toMatchObject({ results: [{ content: "signup.js\n", isError: false }] });

  expect(prs).toHaveLength(1);
  expect(prs[0]).toMatchObject({ head: branch, draft: true });
  expect(prs[0]!.body).toMatch(/^Closes #4\n/);
  expect(prs[0]!.body).toMatch(/### 1\. Sign up\n[^]*added sign-up[^]*### 3\. Reset\n[^]*added reset/);
  expect(prs[0]!.body.match(/✅ `git status --short`/g)).toHaveLength(4); // each part, then once with its output
  expect(prs[0]!.body.match(/<details>/g)).toHaveLength(1);

  expect(await approve()).toContain("already in PR #9");
  expect(llm.requests).toHaveLength(7);
});

it("stops at a part that hits a limit, and finishes that part first next time", async () => {
  const { prs, llm, approve } = setup(
    [
      write("signup.js"),
      { text: "done 1" },
      write("login-half.js"),
      write("login-half2.js"),
      // The second run starts here.
      write("login.js"),
      { text: "done 2" },
      write("reset.js"),
      { text: "done 3" },
    ],
    "maxIterations: 2",
  );
  expect(await approve()).toMatch(/Stopped at part 2 of 3 \("Log in"\)[^]*iteration limit/);
  expect(prs).toEqual([]);
  expect(messages()[0]).toContain("IssueOrchestrator-Part: 100/2 (incomplete)");

  expect(await approve()).toContain("draft PR #9");
  expect(llm.requests[4]!.messages[0]).toMatchObject({ content: expect.stringContaining("Do Log in.") });
  expect(files()).toEqual(["README.md", "login-half.js", "login-half2.js", "login.js", "reset.js", "signup.js"]);
  expect(prs[0]!.body).toMatch(/### 1\. Sign up\n[^]*earlier run[^]*### 2\. Log in\n[^]*done 2/);
});

it("opens the PR on the next try when only that failed", async () => {
  const { github, prs, llm, approve } = setup(
    ["a.js", "b.js", "c.js"].flatMap((path) => [write(path), { text: "ok" }]),
  );
  const create = github.createPullRequest;
  github.createPullRequest = async () => {
    throw new Error("GitHub Actions is not permitted to create or approve pull requests.");
  };
  expect(await approve()).toMatch(/Allow GitHub Actions[^]*`\/approve all` again to open the PR/);
  const calls = llm.requests.length;
  github.createPullRequest = create;
  expect(await approve()).toContain("draft PR #9");
  expect(prs).toHaveLength(1);
  expect(llm.requests).toHaveLength(calls);
});

it("closes sub-issues that already exist, and skips the ones already done", async () => {
  const { prs, subIssues, posted, approve } = setup([write("x.js"), { text: "ok" }, write("y.js"), { text: "ok" }]);
  subIssues.push(
    { number: 11, body: `a\n${subIssueMarker(100, 1)}`, closed: true },
    { number: 12, body: `b\n${subIssueMarker(100, 2)}`, closed: false },
    { number: 13, body: `c\n${subIssueMarker(100, 3)}`, closed: false },
  );
  await approve();
  expect(posted[0]).toContain("from part 2 of 3");
  expect(messages()).toHaveLength(2);
  expect(prs[0]!.body).toMatch(/^Closes #4\nCloses #12\nCloses #13\n/);
  expect(prs[0]!.body).toContain("Already done in #11.");
});

it("leaves a branch with other work alone", async () => {
  git(remote, "branch", branch, "main");
  const { llm, approve } = setup([{ text: "unused" }]);
  expect(await approve()).toMatch(/already exists, with other work/);
  expect(llm.requests).toEqual([]);
});

it("says so when no part changes anything", async () => {
  const { prs, approve } = setup([{ text: "nothing to do" }]);
  expect(await approve()).toContain("without changing any files");
  expect(prs).toEqual([]);
});

it("reads commit messages, and tells a missing branch from an error", async () => {
  const client = (request: () => Promise<{ data: unknown }>) => createGitHubClient({ request }, async () => "");
  const fail = (status: number) => () => Promise.reject(Object.assign(new Error("x"), { status }));
  const repo = { owner: "acme", repo: "demo" };
  const found = client(async () => ({ data: [{ commit: { message: "m" } }] }));
  expect(await found.listCommitMessages(repo, branch)).toEqual(["m"]);
  expect(await client(fail(404)).listCommitMessages(repo, branch)).toBeNull();
  await expect(client(fail(500)).listCommitMessages(repo, branch)).rejects.toThrow();
});
