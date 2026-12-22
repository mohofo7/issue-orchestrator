/**
 * The dashboard: server-rendered pages under /dashboard, with no client-side
 * JavaScript. Access is checked with GitHub on every request, not only at sign-in.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { listMcpTools } from "../agent/mcp.js";
import { mergeRepoConfig, parseRepoConfig, REPO_CONFIG_PATH } from "../config/repo-config.js";
import type { Logger } from "../core/logger.js";
import { GLOBAL_SCOPE, mcpServerSchema, repoScope, type Settings, skillSchema } from "../settings/settings.js";
import { fieldText, type FormErrors, parseConfigForm, splitLines } from "./config-form.js";
import type { DashboardGitHub, RepoAccess } from "./github.js";
import { loginCookie, randomToken, type Session, Sessions } from "./sessions.js";
import { STYLE } from "./style.js";
import {
  homePage,
  mcpListPage,
  mcpPage,
  type McpView,
  messagePage,
  type PageContext,
  scopePage,
  skillPage,
} from "./views.js";

export interface DashboardOptions {
  settings: Settings;
  github: DashboardGitHub;
  /** GitHub logins, in lower case, that manage shared settings and MCP servers. */
  admins: string[];
  log: Logger;
}

const MAX_BODY_BYTES = 256 * 1024;

const SECURITY_HEADERS = {
  "content-security-policy":
    "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "x-content-type-options": "nosniff",
  "referrer-policy": "same-origin",
  "cache-control": "no-store",
};

/** A response to send as is, thrown from anywhere in a handler. */
class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly title: string,
    message: string,
  ) {
    super(message);
  }
}

const page = (body: string, status = 200) =>
  new Response(body, { status, headers: { "content-type": "text/html; charset=utf-8" } });

const redirect = (location: string, cookies: string[] = []) =>
  new Response(null, {
    status: 303,
    headers: [["location", location], ...cookies.map((c) => ["set-cookie", c] as [string, string])],
  });

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, "Too much text", "Shorten it and try again.");
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString("utf8"));
}

function formErrors(error: z.ZodError): FormErrors {
  const errors: FormErrors = {};
  for (const issue of error.issues) errors[String(issue.path[0])] ??= issue.message;
  return errors;
}

const text = (form: URLSearchParams, name: string) => (form.get(name) ?? "").replaceAll("\r\n", "\n").trim();

/** Handles requests under /dashboard. Returns false for any other path. */
export function createDashboard(options: DashboardOptions) {
  const { settings, github, admins, log } = options;
  const sessions = new Sessions();

  async function signIn(url: URL, cookies: string | undefined): Promise<Response> {
    const login = loginCookie.read(cookies);
    const code = url.searchParams.get("code");
    if (!login || !code || url.searchParams.get("state") !== login.state) {
      throw new HttpError(400, "Sign-in didn't finish", "It expired or was cancelled. Try again.");
    }
    const user = await github.signIn(code, login.verifier);
    log.info("dashboard sign-in", { login: user.login });
    return redirect("/dashboard", [sessions.create(user), loginCookie.clear()]);
  }

  async function requireRepoAdmin(session: Session, owner: string, repo: string): Promise<RepoAccess> {
    const access = await github.findRepo(owner, repo);
    if (!access || (await access.github.getPermission(access, session.login)) !== "admin") {
      // The same answer for both, so this can't be used to find private repos.
      throw new HttpError(404, "Repository not found", "The app isn't installed there, or you aren't an admin of it.");
    }
    return access;
  }

  /** The config, prompts and skills pages, for one repo or for the shared defaults. */
  async function scopeRoutes(
    ctx: PageContext,
    req: IncomingMessage,
    url: URL,
    base: string,
    rest: string,
    access: RepoAccess | null,
  ): Promise<Response | null> {
    const scope = access ? repoScope(access.id) : GLOBAL_SCOPE;
    const title = access ? `${access.owner}/${access.repo}` : "Defaults";
    const user = ctx.session.login;
    const isPost = req.method === "POST";

    if (rest === "") {
      const form = isPost ? await readForm(req) : null;
      const parsed = form && parseConfigForm(form);
      if (parsed?.ok) {
        await settings.saveConfig(scope, parsed.config, user);
        log.info("dashboard config saved", { login: user, scope });
        return redirect(`${base}?done=saved`);
      }
      const [saved, shared, skills, sharedSkills, servers, ymlText] = await Promise.all([
        settings.getConfig(scope),
        access ? settings.getConfig(GLOBAL_SCOPE) : {},
        settings.listSkills(scope),
        access ? settings.listSkills(GLOBAL_SCOPE) : [],
        settings.listMcpServers(),
        access ? access.github.getFile(access, REPO_CONFIG_PATH) : null,
      ]);
      const yml = parseRepoConfig(ymlText);
      return page(
        scopePage(ctx, {
          base,
          title,
          value: (path) => (form ? (form.get(path) ?? "") : (fieldText(saved, path) ?? "")),
          errors: parsed ? parsed.errors : {},
          inherited: mergeRepoConfig([shared]),
          yml: yml.ok ? yml.raw : {},
          ymlError: yml.ok ? undefined : yml.error,
          skills,
          sharedSkills,
          mcpServers: access
            ? servers.filter((s) => s.tools.length && s.repos.some((r) => r.id === access.id)).map((s) => s.name)
            : undefined,
        }),
        parsed ? 422 : 200,
      );
    }

    const name = url.searchParams.get("name");
    const existing = name ? (await settings.listSkills(scope)).find((s) => s.name === name) : undefined;
    if (name && !existing) throw new HttpError(404, "Skill not found", "It may have been deleted.");

    if (rest === "/skills/delete" && isPost && existing) {
      await settings.deleteSkill(scope, existing.name);
      log.info("dashboard skill deleted", { login: user, scope, skill: existing.name });
      return redirect(`${base}?done=deleted`);
    }
    if (rest === "/skills/edit") {
      const view = { base, scopeTitle: title, isNew: !existing };
      if (!isPost) {
        const skill = existing ?? { name: "", description: "", body: "" };
        return page(skillPage(ctx, { ...view, skill, errors: {} }));
      }
      const form = await readForm(req);
      const skill = {
        name: existing?.name ?? text(form, "name"),
        description: text(form, "description"),
        body: text(form, "body"),
      };
      const parsed = skillSchema.safeParse(skill);
      const errors = parsed.success ? {} : formErrors(parsed.error);
      if (!existing && (await settings.listSkills(scope)).some((s) => s.name === skill.name)) {
        errors.name = "A skill with this name already exists.";
      }
      if (!parsed.success || Object.keys(errors).length) {
        return page(skillPage(ctx, { ...view, skill, errors }), 422);
      }
      await settings.saveSkill(scope, parsed.data, user);
      log.info("dashboard skill saved", { login: user, scope, skill: skill.name });
      return redirect(`${base}?done=saved`);
    }
    return null;
  }

  async function mcpRoutes(ctx: PageContext, req: IncomingMessage, url: URL, rest: string): Promise<Response | null> {
    const user = ctx.session.login;
    const isPost = req.method === "POST";
    const servers = await settings.listMcpServers();
    if (rest === "" && !isPost) return page(mcpListPage(ctx, servers));

    const name = url.searchParams.get("name");
    const existing = servers.find((s) => s.name === name);
    if (name && !existing) throw new HttpError(404, "Server not found", "It may have been deleted.");

    if (rest === "/delete" && isPost && existing) {
      await settings.deleteMcpServer(existing.name);
      log.info("dashboard MCP server deleted", { login: user, server: existing.name });
      return redirect("/dashboard/mcp?done=deleted");
    }
    if (rest !== "/edit") return null;

    let view: McpView = {
      name: existing?.name ?? "",
      url: existing?.url ?? "",
      header: existing?.header ?? "Authorization",
      repos: existing?.repos.map((r) => r.name).join("\n") ?? "",
      hasCredential: Boolean(existing?.sealedCredential),
      isNew: !existing,
      allowed: existing?.tools ?? [],
      offered: [],
      errors: {},
    };
    if (isPost) {
      const form = await readForm(req);
      const credential = text(form, "credential");
      view = {
        ...view,
        name: existing?.name ?? text(form, "name"),
        url: text(form, "url"),
        header: text(form, "header"),
        repos: text(form, "repos"),
        allowed: form.getAll("tools"),
      };
      const errors: FormErrors = {};
      if (!existing && servers.some((s) => s.name === view.name)) {
        errors.name = "A server with this name already exists.";
      }
      if (/[^\x20-\x7e]/.test(credential)) errors.credential = "Use one line of plain characters.";
      const names = splitLines(view.repos);
      const found = await Promise.all(
        names.map((n) => {
          const match = /^([\w.-]+)\/([\w.-]+)$/.exec(n);
          return match ? github.findRepo(match[1]!, match[2]!) : null;
        }),
      );
      const unknown = names.filter((_, i) => !found[i]);
      if (unknown.length) errors.repos = `The app isn't installed on: ${unknown.join(", ")}`;

      const parsed = mcpServerSchema.safeParse({
        name: view.name,
        url: view.url,
        header: view.header,
        repos: found.filter((r) => r !== null).map((r) => ({ id: r.id, name: `${r.owner}/${r.repo}` })),
        tools: view.allowed,
      });
      if (!parsed.success) Object.assign(errors, formErrors(parsed.error));
      else if (
        existing?.sealedCredential &&
        !credential &&
        new URL(existing.url).origin !== new URL(parsed.data.url).origin
      ) {
        errors.credential =
          "The address changed, so enter the credential again. This keeps it from going to a new server.";
      }
      if (parsed.success && !Object.keys(errors).length) {
        await settings.saveMcpServer(parsed.data, credential || undefined, user);
        log.info("dashboard MCP server saved", { login: user, server: view.name });
        return redirect(`/dashboard/mcp/edit?name=${view.name}&done=saved`);
      }
      view.errors = errors;
    }
    if (existing) {
      try {
        view.offered = await listMcpTools(settings.connection(existing));
      } catch (error) {
        view.connectionError = (error as Error).message;
      }
    }
    return page(mcpPage(ctx, view), isPost ? 422 : 200);
  }

  async function route(req: IncomingMessage, url: URL): Promise<Response> {
    const path = url.pathname.replace(/\/$/, "");
    const cookies = req.headers.cookie;
    const isPost = req.method === "POST";
    if (!isPost && req.method !== "GET") throw new HttpError(405, "Not allowed", "Use a link or a form on this site.");
    // Browsers set this header themselves, so another site can't fake a form post from here.
    if (isPost && req.headers["sec-fetch-site"] !== "same-origin") {
      throw new HttpError(403, "Request blocked", "Changes must be sent from the dashboard itself, over HTTPS.");
    }

    if (!isPost && path === "/dashboard/style.css") {
      return new Response(STYLE, { headers: { "content-type": "text/css; charset=utf-8" } });
    }
    if (!isPost && path === "/dashboard/login") {
      const [state, verifier] = [randomToken(), randomToken()];
      return redirect(github.authorizeUrl(state, verifier), [loginCookie.create(state, verifier)]);
    }
    if (!isPost && path === "/dashboard/callback") return signIn(url, cookies);
    if (isPost && path === "/dashboard/logout") return redirect("/dashboard", [sessions.end(cookies)]);

    const session = sessions.get(cookies);
    if (!session) {
      return page(
        messagePage("IssueOrchestrator settings", "Sign in to manage config, prompts, skills and MCP servers.", {
          href: "/dashboard/login",
          label: "Sign in with GitHub",
        }),
        path === "/dashboard" ? 200 : 401,
      );
    }
    const isAdmin = admins.includes(session.login.toLowerCase());
    const done = url.searchParams.get("done");
    const notice = done === "saved" ? "Saved. The next run uses it." : done === "deleted" ? "Deleted." : undefined;
    const ctx: PageContext = { session, isAdmin, path, notice };

    if (!isPost && path === "/dashboard") return page(homePage(ctx));

    const [, area, rest] = /^\/dashboard\/(defaults|mcp)(\/.*)?$/.exec(path) ?? [];
    if (area) {
      if (!isAdmin) {
        throw new HttpError(
          403,
          "Not for this account",
          "Only people listed in ISSUEORCHESTRATOR_ADMINS can open this.",
        );
      }
      const response =
        area === "mcp"
          ? await mcpRoutes(ctx, req, url, rest ?? "")
          : await scopeRoutes(ctx, req, url, "/dashboard/defaults", rest ?? "", null);
      if (response) return response;
    }
    const [, owner, repo, repoRest] = /^\/dashboard\/repos\/([\w.-]+)\/([\w.-]+)(\/.*)?$/.exec(path) ?? [];
    if (owner && repo) {
      const access = await requireRepoAdmin(session, owner, repo);
      const base = `/dashboard/repos/${access.owner}/${access.repo}`;
      const response = await scopeRoutes(ctx, req, url, base, repoRest ?? "", access);
      if (response) return response;
    }
    throw new HttpError(404, "Page not found", "Check the address, or go back to the settings.");
  }

  return async (req: IncomingMessage, res: ServerResponse): Promise<boolean> => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/dashboard" && !url.pathname.startsWith("/dashboard/")) return false;
    let response: Response;
    try {
      response = await route(req, url);
    } catch (error) {
      const known = error instanceof HttpError;
      if (!known) log.error("dashboard request failed", { path: url.pathname, error: String(error) });
      const title = known ? error.title : "Something went wrong";
      const message = known ? error.message : "Try again. If it keeps happening, check the server's log.";
      response = page(
        messagePage(title, message, { href: "/dashboard", label: "Go to settings" }),
        known ? error.status : 500,
      );
    }
    res.writeHead(response.status, {
      ...SECURITY_HEADERS,
      ...Object.fromEntries([...response.headers].filter(([name]) => name !== "set-cookie")),
      "set-cookie": response.headers.getSetCookie(),
    });
    res.end(await response.text());
    return true;
  };
}
