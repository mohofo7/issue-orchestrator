/** The GitHub calls the dashboard makes: signing people in and checking what they administer. */
import { createHash } from "node:crypto";
import type { App } from "@octokit/app";
import { createGitHubClient, isNotFound, type GitHubClient } from "../github/client.js";

export interface RepoAccess {
  id: number;
  owner: string;
  repo: string;
  /** Acts as the app's installation on this repo. */
  github: GitHubClient;
}

export interface SignedInUser {
  login: string;
  /** Repos with the app installed that the user administers, as owner/repo. For navigation only. */
  repos: string[];
}

export interface DashboardGitHub {
  authorizeUrl(state: string, verifier: string): string;
  /** Trades the code for a token, reads the user with it, then forgets the token. */
  signIn(code: string, verifier: string): Promise<SignedInUser>;
  /** The repo, or null when the app isn't installed on it. */
  findRepo(owner: string, repo: string): Promise<RepoAccess | null>;
}

export interface OAuthOptions {
  clientId: string;
  clientSecret: string;
  apiBaseUrl?: string;
}

const MAX_PAGES = 10;

export function createDashboardGitHub(app: App, options: OAuthOptions): DashboardGitHub {
  const apiUrl = (options.apiBaseUrl ?? "https://api.github.com").replace(/\/$/, "");
  // api.github.com -> github.com, and github.example.com/api/v3 -> github.example.com
  const { protocol, host } = new URL(apiUrl);
  const webUrl = `${protocol}//${host.replace(/^api\./, "")}`;

  async function call(url: string, init: RequestInit): Promise<unknown> {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`GitHub answered ${res.status} for ${new URL(url).pathname}`);
    return res.json();
  }

  return {
    authorizeUrl(state, verifier) {
      const query = new URLSearchParams({
        client_id: options.clientId,
        state,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
      });
      return `${webUrl}/login/oauth/authorize?${query}`;
    },

    async signIn(code, verifier) {
      const grant = (await call(`${webUrl}/login/oauth/access_token`, {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({
          client_id: options.clientId,
          client_secret: options.clientSecret,
          code,
          code_verifier: verifier,
        }),
      })) as { access_token?: string; error?: string };
      if (!grant.access_token) throw new Error(`GitHub refused the sign-in: ${grant.error ?? "no token"}`);

      const headers = { accept: "application/vnd.github+json", authorization: `Bearer ${grant.access_token}` };
      const pages = async <T>(path: string, key: string): Promise<T[]> => {
        const items: T[] = [];
        for (let page = 1; page <= MAX_PAGES; page++) {
          const data = (await call(`${apiUrl}${path}?per_page=100&page=${page}`, { headers })) as Record<string, T[]>;
          items.push(...data[key]!);
          if (data[key]!.length < 100) break;
        }
        return items;
      };

      const user = (await call(`${apiUrl}/user`, { headers })) as { login: string };
      const installations = await pages<{ id: number; suspended_at: string | null }>(
        "/user/installations",
        "installations",
      );
      const repos = await Promise.all(
        installations
          .filter((i) => !i.suspended_at)
          .map((i) =>
            pages<{ full_name: string; permissions?: { admin?: boolean } }>(
              `/user/installations/${i.id}/repositories`,
              "repositories",
            ),
          ),
      );
      return {
        login: user.login,
        repos: repos
          .flat()
          .filter((r) => r.permissions?.admin)
          .map((r) => r.full_name)
          .sort((a, b) => a.localeCompare(b)),
      };
    },

    async findRepo(owner, repo) {
      try {
        const { data: installation } = await app.octokit.request("GET /repos/{owner}/{repo}/installation", {
          owner,
          repo,
        });
        const octokit = await app.getInstallationOctokit(installation.id);
        const { data } = await octokit.request("GET /repos/{owner}/{repo}", { owner, repo });
        const github = createGitHubClient(octokit, () => Promise.reject(new Error("The dashboard never pushes.")));
        return { id: Number(data.id), owner: data.owner.login, repo: data.name, github };
      } catch (error) {
        if (isNotFound(error)) return null;
        throw error;
      }
    },
  };
}
