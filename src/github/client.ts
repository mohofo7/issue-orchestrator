import type { ChangedFile } from "../core/diff.js";
import type { RepoRef } from "../core/events.js";

export interface Issue {
  number: number;
  title: string;
  body: string;
  author: string;
}

export interface SubIssue {
  number: number;
  body: string;
  closed: boolean;
}

export type Permission = "admin" | "write" | "read" | "none";

export interface Comment {
  id: number;
  author: string;
  isBot: boolean;
  body: string;
}

export interface RepoInfo {
  defaultBranch: string;
  /** HTTPS clone URL, without credentials. */
  cloneUrl: string;
}

export interface PullRequestRef {
  number: number;
  url: string;
}

export interface PullRequest extends PullRequestRef {
  title: string;
  body: string;
  headRef: string;
  headSha: string;
  baseRef: string;
  /** False when the head branch lives in a fork. */
  sameRepo: boolean;
  state: string;
}

/** An inline comment on a line of the new version of a file. */
export interface ReviewComment {
  path: string;
  line: number;
  body: string;
}

/** An inline comment that is already on a pull request. */
export interface ReviewThreadComment {
  isBot: boolean;
  path: string;
  /** Null when the line is no longer in the diff, or when the comment is on the whole file. */
  line: number | null;
  diffHunk: string;
  body: string;
}

/** The small slice of the GitHub API that IssueOrchestrator uses. Easy to mock in tests. */
export interface GitHubClient {
  getIssue(repo: RepoRef, issueNumber: number): Promise<Issue>;
  listComments(repo: RepoRef, issueNumber: number): Promise<Comment[]>;
  createComment(repo: RepoRef, issueNumber: number, body: string): Promise<{ id: number; url: string }>;
  listSubIssues(repo: RepoRef, parentNumber: number): Promise<SubIssue[]>;
  /** Opens an issue as a sub-issue of `parentNumber`. */
  createSubIssue(repo: RepoRef, parentNumber: number, issue: { title: string; body: string }): Promise<SubIssue>;
  getPermission(repo: RepoRef, username: string): Promise<Permission>;
  getRepoInfo(repo: RepoRef): Promise<RepoInfo>;
  /** All file paths in the repo at `ref`. */
  listFiles(repo: RepoRef, ref: string): Promise<string[]>;
  /** File text at `ref`, or null when the file doesn't exist. */
  getFile(repo: RepoRef, path: string, ref?: string): Promise<string | null>;
  /** Messages of the latest 100 commits on a branch, or null when it doesn't exist. */
  listCommitMessages(repo: RepoRef, branch: string): Promise<string[] | null>;
  /** The open PR from `head` (a branch in the same repo), if any. */
  findPullRequest(repo: RepoRef, head: string): Promise<PullRequestRef | null>;
  createPullRequest(
    repo: RepoRef,
    pr: { title: string; body: string; head: string; base: string; draft: boolean },
  ): Promise<PullRequestRef>;
  getPullRequest(repo: RepoRef, number: number): Promise<PullRequest>;
  listChangedFiles(repo: RepoRef, prNumber: number): Promise<ChangedFile[]>;
  /** Posts a review that only comments. It never approves or blocks the pull request. */
  createReview(
    repo: RepoRef,
    prNumber: number,
    review: { commitSha: string; body: string; comments: ReviewComment[] },
  ): Promise<void>;
  getReviewComment(repo: RepoRef, commentId: number): Promise<ReviewThreadComment>;
  /** The first comment of each unresolved review thread. */
  listOpenReviewComments(repo: RepoRef, prNumber: number): Promise<ReviewThreadComment[]>;
  /** Replies in the thread of an inline review comment. `commentId` must be the first comment of the thread. */
  replyToReviewComment(repo: RepoRef, prNumber: number, commentId: number, body: string): Promise<void>;
  /** Adds an 👀 reaction to show a comment was picked up. */
  acknowledge(repo: RepoRef, comment: { id: number; isReviewComment: boolean }): Promise<void>;
  /** A token that can push to the repo. Never put it in prompts, comments or logs. */
  getToken(): Promise<string>;
}

/** Any Octokit instance: from @octokit/app (server mode) or built from a token (Action mode). */
export interface OctokitLike {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  request: (route: string, params?: Record<string, unknown>) => Promise<{ data: any }>;
}

// Only GraphQL says which threads are resolved.
// shortcut: reads the newest 100 threads, add paging if pull requests get more.
const OPEN_THREADS_QUERY = `query ($owner: String!, $repo: String!, $number: Int!) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $number) {
      reviewThreads(last: 100) {
        nodes {
          isResolved
          comments(first: 1) { nodes { author { __typename } path line diffHunk body } }
        }
      }
    }
  }
}`;

interface ThreadNode {
  isResolved: boolean;
  comments: {
    nodes: {
      author: { __typename: string } | null;
      path: string;
      line: number | null;
      diffHunk: string;
      body: string;
    }[];
  };
}

function isNotFound(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { status?: number }).status === 404;
}

export function createGitHubClient(octokit: OctokitLike, getToken: () => Promise<string>): GitHubClient {
  return {
    getToken,

    async listComments({ owner, repo }, issueNumber) {
      const comments: Comment[] = [];
      for (let page = 1; page <= 10; page++) {
        const { data } = await octokit.request("GET /repos/{owner}/{repo}/issues/{issue_number}/comments", {
          owner,
          repo,
          issue_number: issueNumber,
          per_page: 100,
          page,
        });
        for (const c of data as { id: number; body?: string; user?: { login: string; type: string } }[]) {
          comments.push({ id: c.id, author: c.user?.login ?? "", isBot: c.user?.type === "Bot", body: c.body ?? "" });
        }
        if (data.length < 100) break;
      }
      return comments;
    },

    async listCommitMessages({ owner, repo }, branch) {
      try {
        const { data } = await octokit.request("GET /repos/{owner}/{repo}/commits", {
          owner,
          repo,
          sha: branch,
          per_page: 100,
        });
        return (data as { commit: { message: string } }[]).map((c) => c.commit.message);
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },

    async findPullRequest({ owner, repo }, head) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/pulls", {
        owner,
        repo,
        head: `${owner}:${head}`,
        state: "open",
      });
      const pr = (data as { number: number; html_url: string }[])[0];
      return pr ? { number: pr.number, url: pr.html_url } : null;
    },

    async getPullRequest({ owner, repo }, number) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/pulls/{pull_number}", {
        owner,
        repo,
        pull_number: number,
      });
      return {
        number: data.number,
        url: data.html_url,
        title: data.title,
        body: data.body ?? "",
        headRef: data.head.ref,
        headSha: data.head.sha,
        baseRef: data.base.ref,
        sameRepo: data.head.repo?.full_name === data.base.repo.full_name,
        state: data.state,
      };
    },

    async listChangedFiles({ owner, repo }, prNumber) {
      const files: ChangedFile[] = [];
      for (let page = 1; page <= 30; page++) {
        const { data } = await octokit.request("GET /repos/{owner}/{repo}/pulls/{pull_number}/files", {
          owner,
          repo,
          pull_number: prNumber,
          per_page: 100,
          page,
        });
        for (const f of data as { filename: string; status: string; patch?: string }[]) {
          files.push({ path: f.filename, status: f.status, patch: f.patch });
        }
        if (data.length < 100) break;
      }
      return files;
    },

    async createReview({ owner, repo }, prNumber, { commitSha, body, comments }) {
      await octokit.request("POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews", {
        owner,
        repo,
        pull_number: prNumber,
        commit_id: commitSha,
        event: "COMMENT",
        body,
        comments: comments.map((c) => ({ ...c, side: "RIGHT" })),
      });
    },

    async getReviewComment({ owner, repo }, commentId) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/pulls/comments/{comment_id}", {
        owner,
        repo,
        comment_id: commentId,
      });
      return {
        isBot: data.user?.type === "Bot",
        path: data.path,
        line: data.line ?? null,
        diffHunk: data.diff_hunk,
        body: data.body,
      };
    },

    async listOpenReviewComments({ owner, repo }, prNumber) {
      const { data } = await octokit.request("POST /graphql", {
        query: OPEN_THREADS_QUERY,
        variables: { owner, repo, number: prNumber },
      });
      // GraphQL reports errors with status 200.
      if (data.errors?.length) throw new Error(data.errors[0].message);
      const threads: ThreadNode[] = data.data.repository.pullRequest.reviewThreads.nodes;
      return threads
        .filter((t) => !t.isResolved)
        .flatMap((t) => t.comments.nodes)
        .map(({ author, path, line, diffHunk, body }) => ({
          isBot: author?.__typename === "Bot",
          path,
          line,
          diffHunk,
          body,
        }));
    },

    async replyToReviewComment({ owner, repo }, prNumber, commentId, body) {
      await octokit.request("POST /repos/{owner}/{repo}/pulls/{pull_number}/comments/{comment_id}/replies", {
        owner,
        repo,
        pull_number: prNumber,
        comment_id: commentId,
        body,
      });
    },

    async acknowledge({ owner, repo }, { id, isReviewComment }) {
      const route = isReviewComment
        ? "POST /repos/{owner}/{repo}/pulls/comments/{comment_id}/reactions"
        : "POST /repos/{owner}/{repo}/issues/comments/{comment_id}/reactions";
      await octokit.request(route, { owner, repo, comment_id: id, content: "eyes" });
    },

    async createPullRequest({ owner, repo }, pr) {
      const { data } = await octokit.request("POST /repos/{owner}/{repo}/pulls", { owner, repo, ...pr });
      return { number: data.number, url: data.html_url };
    },

    async getIssue({ owner, repo }, issueNumber) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/issues/{issue_number}", {
        owner,
        repo,
        issue_number: issueNumber,
      });
      return { number: data.number, title: data.title, body: data.body ?? "", author: data.user?.login ?? "" };
    },

    async listSubIssues({ owner, repo }, parentNumber) {
      // GitHub allows 100 sub-issues per issue, so one page holds them all.
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/issues/{issue_number}/sub_issues", {
        owner,
        repo,
        issue_number: parentNumber,
        per_page: 100,
      });
      return (data as { number: number; body?: string | null; state: string }[]).map(({ number, body, state }) => ({
        number,
        body: body ?? "",
        closed: state === "closed",
      }));
    },

    async createSubIssue({ owner, repo }, parentNumber, { title, body }) {
      const { data: parent } = await octokit.request("GET /repos/{owner}/{repo}/issues/{issue_number}", {
        owner,
        repo,
        issue_number: parentNumber,
      });
      const { data } = await octokit.request("POST /repos/{owner}/{repo}/issues", {
        owner,
        repo,
        title,
        body,
        parent_issue_id: parent.id, // the id, not the number
      });
      return { number: data.number, body, closed: false };
    },

    async createComment({ owner, repo }, issueNumber, body) {
      const { data } = await octokit.request("POST /repos/{owner}/{repo}/issues/{issue_number}/comments", {
        owner,
        repo,
        issue_number: issueNumber,
        body,
      });
      return { id: data.id, url: data.html_url };
    },

    async getPermission({ owner, repo }, username) {
      try {
        const { data } = await octokit.request("GET /repos/{owner}/{repo}/collaborators/{username}/permission", {
          owner,
          repo,
          username,
        });
        return data.permission as Permission;
      } catch (err) {
        if (isNotFound(err)) return "none";
        throw err;
      }
    },

    async getRepoInfo({ owner, repo }) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}", { owner, repo });
      return { defaultBranch: data.default_branch, cloneUrl: data.clone_url };
    },

    async listFiles({ owner, repo }, ref) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}/git/trees/{tree_sha}", {
        owner,
        repo,
        tree_sha: ref,
        recursive: "1",
      });
      return (data.tree as { path: string; type: string }[]).filter((e) => e.type === "blob").map((e) => e.path);
    },

    async getFile({ owner, repo }, path, ref) {
      try {
        const { data } = await octokit.request("GET /repos/{owner}/{repo}/contents/{path}", {
          owner,
          repo,
          path,
          ...(ref ? { ref } : {}),
        });
        if (Array.isArray(data) || data.type !== "file" || typeof data.content !== "string") return null;
        return Buffer.from(data.content, "base64").toString("utf8");
      } catch (err) {
        if (isNotFound(err)) return null;
        throw err;
      }
    },
  };
}
