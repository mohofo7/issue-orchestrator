import type { RepoRef } from "../core/events.js";

export interface Issue {
  number: number;
  title: string;
  body: string;
  author: string;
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

/** The small slice of the GitHub API that IssuePilot uses. Easy to mock in tests. */
export interface GitHubClient {
  getIssue(repo: RepoRef, issueNumber: number): Promise<Issue>;
  listComments(repo: RepoRef, issueNumber: number): Promise<Comment[]>;
  createComment(repo: RepoRef, issueNumber: number, body: string): Promise<{ id: number; url: string }>;
  getPermission(repo: RepoRef, username: string): Promise<Permission>;
  getRepoInfo(repo: RepoRef): Promise<RepoInfo>;
  /** All file paths in the repo at `ref`. */
  listFiles(repo: RepoRef, ref: string): Promise<string[]>;
  /** File text at `ref`, or null when the file doesn't exist. */
  getFile(repo: RepoRef, path: string, ref?: string): Promise<string | null>;
  /** The open PR from `head` (a branch in the same repo), if any. */
  findPullRequest(repo: RepoRef, head: string): Promise<PullRequestRef | null>;
  createPullRequest(
    repo: RepoRef,
    pr: { title: string; body: string; head: string; base: string; draft: boolean },
  ): Promise<PullRequestRef>;
  /** A token that can push to the repo. Never put it in prompts, comments or logs. */
  getToken(): Promise<string>;
}

/** Any Octokit instance: from @octokit/app (server mode) or built from a token (Action mode). */
export interface OctokitLike {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  request: (route: string, params?: Record<string, unknown>) => Promise<{ data: any }>;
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
