import { randomBytes } from "node:crypto";
import type { SignedInUser } from "./github.js";

const SESSION_HOURS = 8;
const SESSION_COOKIE = "__Host-issueorchestrator";
const LOGIN_COOKIE = "__Host-issueorchestrator-login";

export type Session = SignedInUser & { expiresAt: number };

export const randomToken = () => randomBytes(32).toString("base64url");

// __Host- cookies are HTTPS-only (browsers also accept them on http://localhost) and can't be set by a sibling domain.
const cookie = (name: string, value: string, maxAge: number) =>
  `${name}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

function readCookie(header: string | undefined, name: string): string | undefined {
  return header
    ?.split(/;\s*/)
    .find((c) => c.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}

/** Signed-in people, kept in memory: a restart signs everyone out. */
export class Sessions {
  private readonly sessions = new Map<string, Session>();

  /** Returns the Set-Cookie value. */
  create(user: SignedInUser): string {
    const now = Date.now();
    for (const [id, s] of this.sessions) if (s.expiresAt <= now) this.sessions.delete(id);
    const id = randomToken();
    this.sessions.set(id, { ...user, expiresAt: now + SESSION_HOURS * 3_600_000 });
    return cookie(SESSION_COOKIE, id, SESSION_HOURS * 3600);
  }

  get(cookies: string | undefined): Session | undefined {
    const session = this.sessions.get(readCookie(cookies, SESSION_COOKIE) ?? "");
    return session && session.expiresAt > Date.now() ? session : undefined;
  }

  end(cookies: string | undefined): string {
    this.sessions.delete(readCookie(cookies, SESSION_COOKIE) ?? "");
    return cookie(SESSION_COOKIE, "", 0);
  }
}

/** Ties a sign-in to the browser that started it: `state` stops forged callbacks, `verifier` is for PKCE. */
export const loginCookie = {
  create: (state: string, verifier: string) => cookie(LOGIN_COOKIE, `${state}.${verifier}`, 600),
  clear: () => cookie(LOGIN_COOKIE, "", 0),
  read(cookies: string | undefined): { state: string; verifier: string } | undefined {
    const [state, verifier] = readCookie(cookies, LOGIN_COOKIE)?.split(".") ?? [];
    return state && verifier ? { state, verifier } : undefined;
  },
};
