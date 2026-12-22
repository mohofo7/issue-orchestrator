import { type RepoConfigInput, REPO_CONFIG_PATH } from "../config/repo-config.js";
import type { Skill } from "../agent/skills.js";
import type { StoredMcpServer } from "../settings/settings.js";
import { CONFIG_FIELDS, type Field, fieldText, type FormErrors, PROMPT_FIELDS } from "./config-form.js";
import { Html, html } from "./html.js";
import type { Session } from "./sessions.js";

export interface PageContext {
  session: Session;
  isAdmin: boolean;
  /** Path of the current page, to mark it in the navigation. */
  path: string;
  notice?: string;
}

const document = (title: string, body: Html) =>
  html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="color-scheme" content="light dark" />
        <title>${title} · IssueOrchestrator</title>
        <link rel="stylesheet" href="/dashboard/style.css" />
      </head>
      <body>
        ${body}
      </body>
    </html>`.text;

/** A page without navigation: sign-in and errors. */
export function messagePage(title: string, text: string, action?: { href: string; label: string }): string {
  return document(
    title,
    html`<main class="message">
      <h1>${title}</h1>
      <p>${text}</p>
      ${action && html`<p><a class="button" href="${action.href}">${action.label}</a></p>`}
    </main>`,
  );
}

function page(ctx: PageContext, title: string, body: Html): string {
  const link = (href: string, label: string) => {
    const current = ctx.path === href || ctx.path.startsWith(`${href}/`);
    return html`<li>
      <a href="${href}" ${current && html`aria-current="page"`}>${label}</a>
    </li>`;
  };
  return document(
    title,
    html`<header>
        <a class="brand" href="/dashboard">IssueOrchestrator</a>
        <form method="post" action="/dashboard/logout">
          <span>${ctx.session.login}</span>
          <button class="quiet">Sign out</button>
        </form>
      </header>
      <div class="shell">
        <nav aria-label="Settings">
          ${
            ctx.isAdmin &&
            html`<h2>All repositories</h2>
              <ul>
                ${link("/dashboard/defaults", "Defaults")} ${link("/dashboard/mcp", "MCP servers")}
              </ul>`
          }
          <h2>Your repositories</h2>
          ${
            ctx.session.repos.length
              ? html`<ul>
                  ${ctx.session.repos.map((r) => link(`/dashboard/repos/${r}`, r))}
                </ul>`
              : html`<p class="hint">None yet</p>`
          }
        </nav>
        <main>
          <h1>${title}</h1>
          ${ctx.notice && html`<p class="notice" role="status">${ctx.notice}</p>`} ${body}
        </main>
      </div>`,
  );
}

export function homePage(ctx: PageContext): string {
  const { session, isAdmin } = ctx;
  return page(
    ctx,
    "Settings",
    html`<p>
        ${
          session.repos.length
            ? "Pick a repository to change its config, prompts and skills."
            : "You don't administer any repository that has this app installed. Install the app on a repository, or ask one of its admins for access."
        }
        ${isAdmin && "Defaults and MCP servers apply to every repository on this server."}
      </p>
      <p class="hint">Just installed the app somewhere? <a href="/dashboard/login">Refresh the list</a>.</p>`,
  );
}

/** A label, its hint and error, and the control. */
function row(name: string, label: string, hint: Html | string, error: string | undefined, control: Html): Html {
  return html`<div class="row">
    <div>
      <label for="${name}">${label}</label>
      <div class="hint" id="${name}-hint">${hint}</div>
    </div>
    <div>${control} ${error && html`<p class="error" id="${name}-error">${error}</p>`}</div>
  </div>`;
}

const describe = (name: string, error?: string) =>
  html`id="${name}" name="${name}" aria-describedby="${name}-hint${error && ` ${name}-error`}"
  ${error && html`aria-invalid="true"`}`;

const textarea = (name: string, value: string, rows: number, error?: string, code = false) =>
  // The newline after the tag is dropped by browsers, so a value that starts with one survives.
  html`<textarea ${describe(name, error)} rows="${rows}" ${code && html`class="code" spellcheck="false"`}>
${value}</textarea>`;

const input = (name: string, value: string, type: string, error?: string, extra?: Html) =>
  html`<input ${describe(name, error)} type="${type}" value="${value}" autocomplete="off" ${extra} />`;

const deleteForm = (action: string, what: string) =>
  html`<details>
    <summary>Delete this ${what}</summary>
    <form method="post" action="${action}">
      <p>This can't be undone.</p>
      <button class="danger">Delete ${what}</button>
    </form>
  </details>`;

export interface ScopeView {
  /** /dashboard/defaults or /dashboard/repos/{owner}/{repo} */
  base: string;
  title: string;
  /** What is saved here, or what the person just typed when it has errors. */
  value: (path: string) => string;
  errors: FormErrors;
  /** Settings that apply when a field here is blank. */
  inherited: RepoConfigInput;
  /** The repo's own file, which wins over this page. */
  yml: RepoConfigInput;
  ymlError?: string;
  skills: Skill[];
  sharedSkills: Skill[];
  /** Names of the MCP servers this repo can use. Not set on the defaults page. */
  mcpServers?: string[];
}

export function scopePage(ctx: PageContext, view: ScopeView): string {
  const field = ({ path, label, hint, type }: Field) => {
    const inherited = fieldText(view.inherited, path);
    const yml = fieldText(view.yml, path);
    const error = view.errors[path];
    const value = view.value(path);
    const notes = html`${hint}
    ${
      yml !== undefined
        ? html`<span class="override"
            >Set to <code>${yml || "(empty)"}</code> in ${REPO_CONFIG_PATH}, which wins.</span
          >`
        : html`<span
            >If blank:
            ${inherited ? html`<code>${type === "lines" ? inherited.replaceAll("\n", ", ") : inherited}</code>` : path === "model" ? "the server's model" : "none"}.</span
          >`
    }`;
    const control =
      type === "lines"
        ? textarea(path, value, 4, error, true)
        : type === "prose"
          ? textarea(path, value, 6, error)
          : input(path, value, "text", error, type === "number" ? html`inputmode="decimal"` : undefined);
    return row(path, label, notes, error, control);
  };
  const skillList = (skills: Skill[], base: string | null) =>
    html`<ul class="list">
      ${skills.map(
        (s) =>
          html`<li>
            ${base ? html`<a href="${base}/skills/edit?name=${s.name}">${s.name}</a>` : html`<strong>${s.name}</strong>`}
            <span>${s.description}</span>
          </li>`,
      )}
    </ul>`;
  const inheritedSkills = view.sharedSkills.filter((s) => !view.skills.some((own) => own.name === s.name));

  return page(
    ctx,
    view.title,
    html`${view.ymlError && html`<p class="error" role="alert">${REPO_CONFIG_PATH} has a problem, so runs stop until it is fixed. ${view.ymlError}</p>`}
      ${Object.keys(view.errors).length > 0 && html`<p class="error" role="alert">Nothing was saved. Fix the marked fields and save again.</p>`}
      <form method="post" action="${view.base}">
        <h2>Config</h2>
        ${CONFIG_FIELDS.map(field)}
        <h2>Prompts</h2>
        ${PROMPT_FIELDS.map(field)}
        <div class="actions"><button>Save config and prompts</button></div>
      </form>
      <section>
        <h2>Skills</h2>
        <p class="hint">
          Instructions the agent loads during builds and <code>/fix</code> when the work calls for them.
        </p>
        ${view.skills.length ? skillList(view.skills, view.base) : html`<p>No skills here yet.</p>`}
        <p><a class="button secondary" href="${view.base}/skills/edit">Add a skill</a></p>
        ${
          inheritedSkills.length > 0 &&
          html`<h3>Shared with every repository</h3>
            ${skillList(inheritedSkills, null)}
            <p class="hint">Add a skill with the same name to replace one here.</p>`
        }
      </section>
      ${
        view.mcpServers &&
        html`<section>
          <h2>MCP servers</h2>
          <p>
            ${view.mcpServers.length ? `The agent can use: ${view.mcpServers.join(", ")}.` : "None are enabled for this repository."}
            <span class="hint">The people who run this server choose them.</span>
          </p>
        </section>`
      }`,
  );
}

export interface SkillView {
  base: string;
  scopeTitle: string;
  skill: Skill;
  isNew: boolean;
  errors: FormErrors;
}

export function skillPage(ctx: PageContext, { base, scopeTitle, skill, isNew, errors }: SkillView): string {
  return page(
    ctx,
    isNew ? "Add a skill" : skill.name,
    html`<p><a href="${base}">Back to ${scopeTitle}</a></p>
      <form method="post" action="${base}/skills/edit${!isNew && `?name=${skill.name}`}">
        ${row("name", "Name", "Lowercase letters, numbers and hyphens.", errors.name, input("name", skill.name, "text", errors.name, isNew ? html`maxlength="32"` : html`readonly`))}
        ${row("description", "When to use it", "The agent reads this to decide whether to load the skill.", errors.description, textarea("description", skill.description, 2, errors.description))}
        ${row("body", "Instructions", "Markdown. The agent sees it only after loading the skill.", errors.body, textarea("body", skill.body, 16, errors.body))}
        <div class="actions"><button>Save skill</button></div>
      </form>
      ${!isNew && deleteForm(`${base}/skills/delete?name=${skill.name}`, "skill")}`,
  );
}

export function mcpListPage(ctx: PageContext, servers: StoredMcpServer[]): string {
  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  return page(
    ctx,
    "MCP servers",
    html`<p>
        Remote tools the agent can use during builds and <code>/fix</code>. A server stays off until you choose its
        repositories and tools.
      </p>
      ${
        servers.length
          ? html`<ul class="list">
              ${servers.map(
                (s) =>
                  html`<li>
                    <a href="/dashboard/mcp/edit?name=${s.name}">${s.name}</a>
                    <span>
                      ${s.repos.length && s.tools.length ? `${count(s.tools.length, "tool")} in ${count(s.repos.length, "repository").replace("repositorys", "repositories")}` : "Off"}
                      · ${new URL(s.url).host}
                    </span>
                  </li>`,
              )}
            </ul>`
          : html`<p>No servers yet.</p>`
      }
      <p><a class="button secondary" href="/dashboard/mcp/edit">Add a server</a></p>`,
  );
}

export interface McpView {
  name: string;
  url: string;
  header: string;
  repos: string;
  hasCredential: boolean;
  isNew: boolean;
  allowed: string[];
  /** What the server offers right now, or why we couldn't ask. */
  offered: { name: string; description: string }[];
  connectionError?: string;
  errors: FormErrors;
}

export function mcpPage(ctx: PageContext, view: McpView): string {
  const { errors, isNew } = view;
  // Keep showing tools that are allowed but missing, so saving never drops them silently.
  const tools = [
    ...view.offered,
    ...view.allowed
      .filter((name) => !view.offered.some((t) => t.name === name))
      .map((name) => ({ name, description: view.connectionError ? "" : "The server doesn't offer this tool now." })),
  ];
  return page(
    ctx,
    isNew ? "Add an MCP server" : view.name,
    html`<p><a href="/dashboard/mcp">Back to MCP servers</a></p>
      <form method="post" action="/dashboard/mcp/edit${!isNew && `?name=${view.name}`}">
        ${row("name", "Name", "Lowercase letters, numbers and hyphens. The agent sees it in tool names.", errors.name, input("name", view.name, "text", errors.name, isNew ? html`maxlength="32"` : html`readonly`))}
        ${row("url", "URL", "The server's Streamable HTTP address.", errors.url, input("url", view.url, "url", errors.url))}
        ${row("header", "Credential header", "Usually Authorization.", errors.header, input("header", view.header, "text", errors.header))}
        ${row("credential", "Credential", view.hasCredential ? "One is saved. Leave blank to keep it." : html`The header's full value, for example <code>Bearer abc123</code>. Leave blank if the server needs none. Stored encrypted and never shown again.`, errors.credential, input("credential", "", "password", errors.credential))}
        ${row("repos", "Repositories", "One owner/repo per line. The agent can use this server only there.", errors.repos, textarea("repos", view.repos, 4, errors.repos, true))}
        ${
          isNew
            ? html`<p class="hint">Save to connect and choose tools.</p>`
            : html`<fieldset>
                <legend>Allowed tools</legend>
                <p class="hint">
                  The agent can call only these, with anything it has read in the repository. Prefer read-only tools.
                </p>
                ${view.connectionError && html`<p class="error" role="alert">${view.connectionError}</p>`}
                ${tools.map(
                  (t) =>
                    html`<label class="check">
                      <input
                        type="checkbox"
                        name="tools"
                        value="${t.name}"
                        ${view.allowed.includes(t.name) && html`checked`}
                      />
                      <span><code>${t.name}</code> <span class="hint">${t.description}</span></span>
                    </label>`,
                )}
                ${!tools.length && !view.connectionError && html`<p>This server offers no tools.</p>`}
              </fieldset>`
        }
        <div class="actions"><button>${isNew ? "Save and connect" : "Save server"}</button></div>
      </form>
      ${!isNew && deleteForm(`/dashboard/mcp/delete?name=${view.name}`, "server")}`,
  );
}
