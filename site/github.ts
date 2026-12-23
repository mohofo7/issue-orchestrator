/** The few GitHub API calls the page makes, straight from the browser. */

export interface RepoFile {
  text: string;
  sha: string;
}

export interface SaveResult {
  message: string;
  url: string;
}

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

const encode = (text: string) =>
  btoa(Array.from(new TextEncoder().encode(text), (byte) => String.fromCharCode(byte)).join(""));
const decode = (base64: string) =>
  new TextDecoder().decode(Uint8Array.from(atob(base64.replace(/\s/g, "")), (c) => c.charCodeAt(0)));

function explain(status: number, message: string): string {
  if (status === 401) return "GitHub didn't accept this token. It may be wrong or expired.";
  if (status === 403)
    return `The token can't do this. It needs Contents: read and write on this repository. (${message})`;
  if (status === 404) return "Not found. Check the repository name, and that the token was given access to it.";
  if (status === 409)
    return "This changed on GitHub since you opened it. Reopen the repository, then make your change again.";
  return `GitHub answered ${status}: ${message}`;
}

export async function openRepo(token: string, fullName: string) {
  const call = async <T>(path: string, method = "GET", body?: object): Promise<T> => {
    const res = await fetch(`https://api.github.com/repos/${fullName}${path}`, {
      method,
      cache: "no-store", // a cached file would carry an old sha and make the next save fail
      headers: { accept: "application/vnd.github+json", authorization: `Bearer ${token}` },
      body: body && JSON.stringify(body),
    });
    const data: unknown = await res.json().catch(() => ({}));
    if (!res.ok)
      throw new GitHubError(res.status, explain(res.status, (data as { message?: string }).message ?? res.statusText));
    return data as T;
  };
  const orNull = (error: unknown) => {
    if (error instanceof GitHubError && error.status === 404) return null;
    throw error;
  };
  const repo = await call<{ full_name: string; default_branch: string }>("");
  const main = repo.default_branch;

  /** Commits one file change to the default branch, or to a new branch ready for a pull request. */
  async function change(
    path: string,
    method: "PUT" | "DELETE",
    body: { message: string; sha?: string; content?: string },
    viaPullRequest: boolean,
  ): Promise<{ sha?: string; result: SaveResult }> {
    let branch = main;
    if (viaPullRequest) {
      branch = `issueorchestrator-settings-${Date.now()}`;
      const head = await call<{ object: { sha: string } }>(`/git/ref/heads/${main}`);
      await call("/git/refs", "POST", { ref: `refs/heads/${branch}`, sha: head.object.sha });
    }
    const data = await call<{ content: { sha: string } | null; commit: { html_url: string } }>(
      `/contents/${path}`,
      method,
      { ...body, branch },
    );
    const base = `https://github.com/${repo.full_name}`;
    return {
      sha: data.content?.sha,
      result: viaPullRequest
        ? {
            message: "Pushed to a new branch. Next, open the pull request",
            url: `${base}/compare/${main}...${branch}?expand=1`,
          }
        : { message: `Saved to ${main}`, url: data.commit.html_url },
    };
  }

  return {
    fullName: repo.full_name,
    defaultBranch: main,

    async read(path: string): Promise<RepoFile | null> {
      const data = await call<{ content: string; sha: string }>(
        `/contents/${path}?ref=${encodeURIComponent(main)}`,
      ).catch(orNull);
      return data && { text: decode(data.content), sha: data.sha };
    },

    /** Folder names under `path`, or none when it doesn't exist. */
    async folders(path: string): Promise<string[]> {
      const url = `/contents/${path}?ref=${encodeURIComponent(main)}`;
      const entries = (await call<{ name: string; type: string }[]>(url).catch(orNull)) ?? [];
      return entries.filter((e) => e.type === "dir").map((e) => e.name);
    },

    save: (path: string, text: string, sha: string | undefined, message: string, viaPullRequest: boolean) =>
      change(path, "PUT", { message, sha, content: encode(text) }, viaPullRequest),

    remove: (path: string, sha: string, message: string, viaPullRequest: boolean) =>
      change(path, "DELETE", { message, sha }, viaPullRequest),
  };
}

export type Repo = Awaited<ReturnType<typeof openRepo>>;
