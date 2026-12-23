/**
 * The settings dashboard: a static page that edits a repo's
 * .github/issueorchestrator.yml and .github/skills through GitHub's API.
 * The token stays in this tab's memory and is gone after a reload.
 */
import { formatSkill, parseSkill, type Skill, skillPath } from "../src/config/skill-file.js";
import { parseRepoConfig, REPO_CONFIG_PATH, type RepoConfigInput } from "../src/config/repo-config.js";
import { parse as parseYaml } from "yaml";
import {
  CONFIG_FIELDS,
  defaultText,
  type Field,
  fieldText,
  type McpRow,
  parseConfigForm,
  PROMPT_FIELDS,
  updateYaml,
} from "./config-form.js";
import { h } from "./dom.js";
import { openRepo, type Repo, type RepoFile, type SaveResult } from "./github.js";

const app = document.getElementById("app")!;
const TOKEN_URL =
  "https://github.com/settings/personal-access-tokens/new?" +
  new URLSearchParams({
    name: "IssueOrchestrator settings",
    description: "Edit IssueOrchestrator settings files",
    contents: "write",
    expires_in: "30",
  });

/** The control with its label, hint and room for an error. */
function row(name: string, label: string, hint: (Node | string)[], control: HTMLElement) {
  control.id = name;
  control.setAttribute("name", name);
  control.setAttribute("aria-describedby", `${name}-hint ${name}-error`);
  return h(
    "div",
    { class: "row" },
    h("div", {}, h("label", { for: name }, label), h("div", { class: "hint", id: `${name}-hint` }, ...hint)),
    h("div", {}, control, h("p", { class: "error", id: `${name}-error` })),
  );
}

const textInput = (value: string, attributes: Record<string, string | boolean> = {}) => {
  const input = h("input", { type: "text", autocomplete: "off", ...attributes });
  input.value = value;
  return input;
};

const textArea = (value: string, rows: number, code = false) => {
  const area = h("textarea", { rows: String(rows), ...(code ? { class: "code", spellcheck: "false" } : {}) });
  area.value = value;
  return area;
};

function showError(form: HTMLElement, name: string, message: string) {
  const at = form.querySelector(`#${CSS.escape(`${name}-error`)}`);
  if (at) at.textContent = message;
  if (message) form.querySelector(`#${CSS.escape(name)}`)?.setAttribute("aria-invalid", "true");
}

function clearErrors(form: HTMLElement) {
  for (const e of form.querySelectorAll(".error")) e.textContent = "";
  for (const e of form.querySelectorAll("[aria-invalid]")) e.removeAttribute("aria-invalid");
}

/** Runs `work` for a form or button: one at a time, with progress and errors in `status`. */
async function run(button: HTMLButtonElement, status: HTMLElement, work: () => Promise<SaveResult | void>) {
  if (button.disabled) return;
  button.disabled = true;
  status.className = "status";
  status.textContent = "Working…";
  try {
    const result = await work();
    status.textContent = "";
    if (result) {
      status.className = "status notice";
      status.append(h("a", { href: result.url, target: "_blank", rel: "noopener" }, result.message), ".");
    }
  } catch (error) {
    status.className = "status problem";
    status.textContent = (error as Error).message;
  } finally {
    button.disabled = false;
  }
}

const statusLine = () => h("p", { class: "status", role: "status" });

function connectPage() {
  const token = textInput("", { type: "password", autocomplete: "current-password", required: true });
  const repo = textInput(location.hash.slice(1), { placeholder: "owner/repo", required: true });
  const button = h("button", {}, "Open settings");
  const status = statusLine();
  const form = h(
    "form",
    {
      submit: (event) => {
        event.preventDefault();
        void run(button, status, async () => {
          const name = repo.value
            .trim()
            .replace(/^https:\/\/github\.com\//, "")
            .replace(/\/$/, "");
          if (!/^[\w.-]+\/[\w.-]+$/.test(name)) throw new Error("Write the repository as owner/repo.");
          await settingsPage(await openRepo(token.value.trim(), name));
        });
      },
    },
    row("repo", "Repository", ["Where IssueOrchestrator runs as a GitHub Action."], repo),
    row(
      "token",
      "GitHub token",
      [
        h("a", { href: TOKEN_URL, target: "_blank", rel: "noopener" }, "Create a fine-grained token"),
        " for this repository only, with Contents set to read and write. It is sent only to GitHub, and this page forgets it when you reload.",
      ],
      token,
    ),
    h("div", { class: "actions" }, button, status),
  );
  app.replaceChildren(
    h(
      "main",
      { class: "connect" },
      h("h1", {}, "IssueOrchestrator settings"),
      h(
        "p",
        {},
        "Edit a repository's config, prompts, skills and MCP servers. Every save is a commit in that repository.",
      ),
      form,
    ),
  );
}

async function settingsPage(repo: Repo) {
  const [config, skills] = await Promise.all([repo.read(REPO_CONFIG_PATH), loadSkillFiles(repo)]);
  history.replaceState(null, "", `#${repo.fullName}`);
  document.title = `${repo.fullName} · IssueOrchestrator settings`;

  const direct = h("input", { type: "radio", name: "target", checked: true });
  const pull = h("input", { type: "radio", name: "target" });
  const viaPullRequest = () => pull.checked;

  app.replaceChildren(
    h(
      "header",
      {},
      h("span", { class: "brand" }, "IssueOrchestrator"),
      h(
        "nav",
        { "aria-label": "Sections" },
        h("a", { href: "#config", click: jump }, "Config"),
        h("a", { href: "#prompts", click: jump }, "Prompts"),
        h("a", { href: "#mcp", click: jump }, "MCP servers"),
        h("a", { href: "#skills", click: jump }, "Skills"),
      ),
      h("button", { class: "quiet", type: "button", click: () => location.reload() }, "Close"),
    ),
    h(
      "main",
      {},
      h("h1", {}, repo.fullName),
      h(
        "fieldset",
        { class: "target" },
        h("legend", {}, "When you save"),
        h("label", { class: "check" }, direct, h("span", {}, `Commit to ${repo.defaultBranch}`)),
        h("label", { class: "check" }, pull, h("span", {}, "Push a new branch and open a pull request")),
        h("p", { class: "hint" }, `Changes take effect once they are on ${repo.defaultBranch}.`),
      ),
      configSection(repo, config, viaPullRequest),
      skillsSection(repo, skills, viaPullRequest),
    ),
  );
}

/** Scrolls to a section without touching the address, which holds the repository name. */
function jump(event: Event) {
  event.preventDefault();
  const target = document.querySelector<HTMLElement>((event.currentTarget as HTMLAnchorElement).getAttribute("href")!)!;
  target.scrollIntoView();
  target.focus({ preventScroll: true });
}

const heading = (id: string, text: string) => h("h2", { id, tabindex: "-1" }, text);

function configSection(repo: Repo, file: RepoFile | null, viaPullRequest: () => boolean): HTMLElement {
  let text = file?.text ?? "";
  let sha = file?.sha;
  const parsed = parseRepoConfig(text);
  if (!parsed.ok) {
    return h(
      "section",
      {},
      heading("config", "Config"),
      h(
        "p",
        { class: "problem", role: "alert" },
        `${REPO_CONFIG_PATH} has a problem, so runs stop until it is fixed. ${parsed.error}`,
      ),
      h(
        "p",
        {},
        h(
          "a",
          {
            href: `https://github.com/${repo.fullName}/edit/${repo.defaultBranch}/${REPO_CONFIG_PATH}`,
            target: "_blank",
            rel: "noopener",
          },
          "Fix it on GitHub",
        ),
        ", then open this repository again.",
      ),
    );
  }
  const current = (parseYaml(text) ?? {}) as RepoConfigInput;

  const field = ({ path, label, hint, type }: Field) => {
    const value = fieldText(current, path);
    const fallback = path === "model" ? "the workflow's model" : defaultText(path) || "none";
    return row(
      path,
      label,
      [hint, h("span", {}, `If blank: ${fallback}.`)],
      type === "lines"
        ? textArea(value, 4, true)
        : type === "prose"
          ? textArea(value, 6)
          : textInput(value, type === "number" ? { inputmode: "decimal" } : {}),
    );
  };

  const servers = h("div", {});
  const snippet = h("div", {});
  const rows = (): McpRow[] =>
    [...servers.children].map((el) => {
      const value = (name: string) => el.querySelector<HTMLInputElement>(`[data-field=${name}]`)!.value;
      return { name: value("name"), url: value("url"), tools: value("tools") };
    });
  const addServer = ({ name, url, tools }: McpRow) => {
    const labeled = (label: string, key: string, control: HTMLElement) => {
      control.dataset.field = key;
      return h("label", {}, label, control);
    };
    const box = h(
      "fieldset",
      { class: "server" },
      h("legend", { class: "visually-hidden" }, "MCP server"),
      labeled("Name", "name", textInput(name)),
      labeled("URL", "url", textInput(url, { type: "url" })),
      labeled("Tools the agent may call, one per line", "tools", textArea(tools, 3, true)),
      h("p", { class: "error" }),
      h(
        "button",
        {
          class: "secondary",
          type: "button",
          click: () => {
            box.remove();
            updateSnippet();
          },
        },
        "Remove server",
      ),
    );
    servers.append(box);
    return box;
  };
  const updateSnippet = () => {
    const origins = [...new Set(rows().flatMap((r) => (URL.canParse(r.url) ? [new URL(r.url).origin] : [])))];
    snippet.replaceChildren(
      ...(origins.length
        ? [
            h(
              "p",
              {},
              "If a server needs a credential, ",
              h(
                "a",
                {
                  href: `https://github.com/${repo.fullName}/settings/secrets/actions/new`,
                  target: "_blank",
                  rel: "noopener",
                },
                "save it as an Actions secret",
              ),
              " and pass it in your workflow file, next to the api-key input:",
            ),
            h(
              "pre",
              { tabindex: "0" },
              `mcp-credentials: |\n${origins.map((o) => `  ${o} Authorization: Bearer \${{ secrets.MCP_TOKEN }}`).join("\n")}`,
            ),
            h(
              "p",
              { class: "hint" },
              "Each credential is sent only to the address on its line, whatever this page saves.",
            ),
          ]
        : []),
    );
  };
  for (const [name, server] of Object.entries(current.mcpServers ?? {})) {
    addServer({ name, url: server.url, tools: server.tools.join("\n") });
  }
  servers.addEventListener("input", updateSnippet);
  updateSnippet();

  const button = h("button", {}, "Save config, prompts and MCP servers");
  const status = statusLine();
  const form = h(
    "form",
    {
      novalidate: true,
      submit: (event) => {
        event.preventDefault();
        void run(button, status, async () => {
          clearErrors(form);
          const value = (path: string) => form.querySelector<HTMLInputElement>(`#${CSS.escape(path)}`)!.value;
          const result = parseConfigForm(value, rows());
          if (!result.ok) {
            for (const [key, message] of Object.entries(result.errors)) {
              const server = /^mcpServers\.(\d+)$/.exec(key)?.[1];
              if (server) servers.children[Number(server)]!.querySelector(".error")!.textContent = message;
              else showError(form, key, message);
            }
            throw new Error("Nothing was saved. Fix the marked fields and save again.");
          }
          const next = updateYaml(text, result.config);
          if (next === text) throw new Error("Nothing changed.");
          // The file can hold settings this form doesn't show, such as a step that uses a server removed here.
          const check = parseRepoConfig(next);
          if (!check.ok) throw new Error(`Nothing was saved. The file would have a problem: ${check.error}`);
          const saved = await repo.save(
            REPO_CONFIG_PATH,
            next,
            sha,
            "Update IssueOrchestrator settings",
            viaPullRequest(),
          );
          if (!viaPullRequest()) [text, sha] = [next, saved.sha];
          return saved.result;
        });
      },
    },
    heading("config", "Config"),
    ...CONFIG_FIELDS.map(field),
    heading("prompts", "Prompts"),
    ...PROMPT_FIELDS.map(field),
    heading("mcp", "MCP servers"),
    h(
      "p",
      { class: "hint" },
      "Remote tools the agent can use during builds and /fix. It can pass anything it has read in the repository to a tool listed here, so add only servers you trust and prefer read-only tools.",
    ),
    servers,
    h(
      "p",
      {},
      h(
        "button",
        {
          class: "secondary",
          type: "button",
          click: () => addServer({ name: "", url: "", tools: "" }).querySelector("input")!.focus(),
        },
        "Add a server",
      ),
    ),
    snippet,
    h("div", { class: "actions" }, button, status),
  );
  return form;
}

interface SkillFile {
  name: string;
  file: RepoFile;
  /** Not set when the file can't be read as a skill. */
  skill?: Skill;
}

async function loadSkillFiles(repo: Repo): Promise<SkillFile[]> {
  const names = await repo.folders(".github/skills");
  const files = await Promise.all(names.map(async (name) => ({ name, file: await repo.read(skillPath(name)) })));
  return files.flatMap(({ name, file }) => {
    if (!file) return [];
    try {
      return [{ name, file, skill: parseSkill(name, file.text) }];
    } catch {
      return [{ name, file }];
    }
  });
}

function skillsSection(repo: Repo, files: SkillFile[], viaPullRequest: () => boolean): HTMLElement {
  const list = h("div", {});
  const status = statusLine();

  const showList = () => {
    files.sort((a, b) => a.name.localeCompare(b.name));
    list.replaceChildren(
      files.length
        ? h(
            "ul",
            { class: "list" },
            ...files.map((entry) =>
              h(
                "li",
                {},
                h("button", { class: "link", type: "button", click: () => showEditor(entry) }, entry.name),
                h(
                  "span",
                  {},
                  entry.skill?.description ?? "This file has no valid description, so builds stop until it is fixed.",
                ),
              ),
            ),
          )
        : h("p", {}, "No skills yet."),
      h("p", {}, h("button", { class: "secondary", type: "button", click: () => showEditor() }, "Add a skill")),
    );
  };

  const showEditor = (entry?: SkillFile) => {
    status.textContent = "";
    status.className = "status";
    const name = textInput(entry?.name ?? "", { readonly: Boolean(entry), maxlength: "64" });
    const description = textArea(entry?.skill?.description ?? "", 2);
    const body = textArea(entry?.skill?.body ?? entry?.file.text ?? "", 16);
    const save = h("button", {}, "Save skill");
    const remove = h("button", { class: "danger", type: "button" }, "Delete skill");

    const finish = (result: SaveResult) => {
      showList();
      return result;
    };
    const form = h(
      "form",
      {
        novalidate: true,
        submit: (event) => {
          event.preventDefault();
          void run(save, status, async () => {
            clearErrors(form);
            const skill = { name: name.value.trim(), description: description.value.trim(), body: body.value.trim() };
            const errors = {
              "skill-name":
                !entry && !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(skill.name)
                  ? "Use lowercase letters, numbers and single hyphens."
                  : !entry && files.some((f) => f.name === skill.name)
                    ? "A skill with this name already exists."
                    : "",
              "skill-description": skill.description ? "" : "Say when the agent should use this skill.",
              "skill-body": skill.body ? "" : "Write the instructions.",
            };
            for (const [key, message] of Object.entries(errors)) showError(form, key, message);
            if (Object.values(errors).some(Boolean))
              throw new Error("Nothing was saved. Fix the marked fields and save again.");

            const text = formatSkill(skill, entry?.skill && entry.file.text);
            const verb = entry ? "Update" : "Add";
            const saved = await repo.save(
              skillPath(skill.name),
              text,
              entry?.file.sha,
              `${verb} the ${skill.name} skill`,
              viaPullRequest(),
            );
            if (!viaPullRequest()) {
              if (entry) files.splice(files.indexOf(entry), 1);
              files.push({ name: skill.name, file: { text, sha: saved.sha! }, skill });
            }
            return finish(saved.result);
          });
        },
      },
      row("skill-name", "Name", ["Lowercase letters, numbers and hyphens. Also the folder's name."], name),
      row(
        "skill-description",
        "When to use it",
        ["The agent reads this to decide whether to load the skill."],
        description,
      ),
      row("skill-body", "Instructions", ["Markdown. The agent sees it only after loading the skill."], body),
      h(
        "div",
        { class: "actions" },
        save,
        h("button", { class: "secondary", type: "button", click: showList }, "Cancel"),
      ),
    );
    remove.addEventListener("click", () => {
      void run(remove, status, async () => {
        const removed = await repo.remove(
          skillPath(entry!.name),
          entry!.file.sha,
          `Remove the ${entry!.name} skill`,
          viaPullRequest(),
        );
        if (!viaPullRequest()) files.splice(files.indexOf(entry!), 1);
        return finish(removed.result);
      });
    });
    list.replaceChildren(
      form,
      ...(entry
        ? [
            h(
              "details",
              {},
              h("summary", {}, "Delete this skill"),
              h("p", {}, "Git history keeps the old file."),
              remove,
            ),
          ]
        : []),
    );
    (entry ? description : name).focus();
  };

  showList();
  return h(
    "section",
    {},
    heading("skills", "Skills"),
    h(
      "p",
      { class: "hint" },
      "Instructions the agent loads during builds and /fix when the work calls for them. They live in .github/skills, where other coding agents can use them too.",
    ),
    list,
    status,
  );
}

connectPage();
