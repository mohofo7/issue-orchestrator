import type { RepoRef } from "../core/events.js";

export interface Issue {
  number: number;
  title: string;
  body: string;
  author: string;
}

export type Permission = "admin" | "write" | "read" | "none";

/** The small slice of the GitHub API that IssuePilot uses. Easy to mock in tests. */
export interface GitHubClient {
  getIssue(repo: RepoRef, issueNumber: number): Promise<Issue>;
  createComment(repo: RepoRef, issueNumber: number, body: string): Promise<{ id: number; url: string }>;
  getPermission(repo: RepoRef, username: string): Promise<Permission>;
  getDefaultBranch(repo: RepoRef): Promise<string>;
  /** All file paths in the repo at `ref`. */
  listFiles(repo: RepoRef, ref: string): Promise<string[]>;
  /** File text at `ref`, or null when the file doesn't exist. */
  getFile(repo: RepoRef, path: string, ref?: string): Promise<string | null>;
}

/** Any Octokit instance: from @octokit/app (server mode) or built from a token (Action mode). */
export interface OctokitLike {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  request: (route: string, params?: Record<string, unknown>) => Promise<{ data: any }>;
}

function isNotFound(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { status?: number }).status === 404;
}

export function createGitHubClient(octokit: OctokitLike): GitHubClient {
  return {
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

    async getDefaultBranch({ owner, repo }) {
      const { data } = await octokit.request("GET /repos/{owner}/{repo}", { owner, repo });
      return data.default_branch;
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
