import { createHash } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeRepo {
  id: number;
  /** Permission by login. */
  permissions: Record<string, "admin" | "write" | "read">;
  yml?: string;
}

/**
 * A GitHub with the app installed on `repos`. Signing in uses the login as the
 * OAuth code: /login/oauth/authorize sends the browser straight back as `nextLogin`.
 */
export async function startFakeGitHub(repos: Record<string, FakeRepo>) {
  const state = { nextLogin: "dana", callback: "", challenges: new Map<string, string>() };
  const http = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    const json = (data: unknown, status = 200) =>
      res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(data));
    let body = "";
    for await (const chunk of req) body += String(chunk);

    if (url.pathname === "/login/oauth/authorize") {
      state.challenges.set(state.nextLogin, url.searchParams.get("code_challenge")!);
      const query = new URLSearchParams({ code: state.nextLogin, state: url.searchParams.get("state")! });
      res.writeHead(302, { location: `${state.callback}?${query}` }).end();
      return;
    }
    if (url.pathname === "/login/oauth/access_token") {
      const { code, code_verifier, client_secret } = JSON.parse(body) as Record<string, string>;
      const challenge = createHash("sha256").update(code_verifier!).digest("base64url");
      if (client_secret !== "client-secret" || state.challenges.get(code!) !== challenge) {
        json({ error: "bad_verification_code" });
        return;
      }
      json({ access_token: `user-token-${code}` });
      return;
    }
    const path = url.pathname.replace("/api/v3", "");
    const user = /^Bearer user-token-(.*)$/.exec(req.headers.authorization ?? "")?.[1];
    if (path === "/user") return void json({ login: user });
    if (path === "/user/installations") return void json({ installations: [{ id: 1, suspended_at: null }] });
    if (path === "/user/installations/1/repositories") {
      const visible = Object.entries(repos).filter(([, r]) => r.permissions[user!]);
      json({
        repositories: visible.map(([full_name, r]) => ({
          full_name,
          permissions: { admin: r.permissions[user!] === "admin" },
        })),
      });
      return;
    }
    if (path === "/app/installations/1/access_tokens") {
      return void json({ token: "ghs_x", expires_at: "2099-01-01T00:00:00Z", permissions: {} }, 201);
    }
    const [, name, rest] = /^\/repos\/([^/]+\/[^/]+)(\/.*)?$/.exec(path) ?? [];
    const repo = repos[name ?? ""];
    if (!repo) return void json({ message: "Not Found" }, 404);
    if (rest === "/installation") return void json({ id: 1 });
    if (!rest) return void json({ id: repo.id, name: name!.split("/")[1], owner: { login: name!.split("/")[0] } });
    const member = /^\/collaborators\/([^/]+)\/permission$/.exec(rest)?.[1];
    if (member) return void json({ permission: repo.permissions[member] ?? "none" });
    if (decodeURIComponent(rest).startsWith("/contents/") && repo.yml) {
      return void json({
        type: "file",
        encoding: "base64",
        content: Buffer.from(repo.yml).toString("base64"),
        size: repo.yml.length,
      });
    }
    json({ message: "Not Found" }, 404);
  });
  await new Promise<void>((r) => http.listen(0, "127.0.0.1", r));
  return Object.assign(state, {
    apiBaseUrl: `http://127.0.0.1:${(http.address() as AddressInfo).port}/api/v3`,
    close: () => new Promise<void>((r) => http.close(() => r())),
  });
}
