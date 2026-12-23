/** Turns the config form into the object the yml holds, and edits the yml without losing its comments. */
import { isMap, parseDocument } from "yaml";
import { defaultRepoConfig, type RepoConfigInput, repoConfigSchema } from "../src/config/repo-config.js";

export interface Field {
  /** Path in the config, such as `triggers.specLabel`. Also the input's name. */
  path: string;
  label: string;
  hint: string;
  type: "text" | "number" | "lines" | "prose";
}

export const CONFIG_FIELDS: Field[] = [
  { path: "model", label: "Model", hint: "A model name your provider knows.", type: "text" },
  { path: "triggers.specLabel", label: "Spec label", hint: "Adding it to an issue asks for a spec.", type: "text" },
  { path: "triggers.buildLabel", label: "Build label", hint: "Adding it to an issue starts a build.", type: "text" },
  {
    path: "allowedCommands",
    label: "Allowed commands",
    hint: "The exact commands the agent may run, one per line. They run without a shell.",
    type: "lines",
  },
  {
    path: "ignorePaths",
    label: "Ignored paths",
    hint: "Glob patterns the agent never reads or commits, one per line. Secret files such as .env are always ignored.",
    type: "lines",
  },
  { path: "commandTimeoutSeconds", label: "Command timeout", hint: "Seconds, from 10 to 1,800.", type: "number" },
  { path: "maxIterations", label: "Iteration limit", hint: "Model calls per run, from 1 to 100.", type: "number" },
  { path: "maxTokensPerRun", label: "Token limit", hint: "Tokens per run, from 10,000 to 5,000,000.", type: "number" },
  { path: "maxCostUsd", label: "Cost limit", hint: "US dollars per run, up to 50.", type: "number" },
];

export const PROMPT_FIELDS: Field[] = [
  { path: "prompts.spec", label: "Spec instructions", hint: "Added to the spec prompt.", type: "prose" },
  { path: "prompts.build", label: "Build instructions", hint: "Added to the build and /fix prompts.", type: "prose" },
];

const FORM_FIELDS = [...CONFIG_FIELDS, ...PROMPT_FIELDS];

/** The value at `path` as form text, or "" when it isn't set. */
export function fieldText(config: RepoConfigInput, path: string): string {
  const value = path
    .split(".")
    .reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], config);
  if (value === undefined) return "";
  return Array.isArray(value) ? value.join("\n") : String(value);
}

export const defaultText = (path: string) => fieldText(defaultRepoConfig, path).replaceAll("\n", ", ");

const splitLines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

export interface McpRow {
  name: string;
  url: string;
  tools: string;
}

export type FormErrors = Record<string, string>;

/** Blank fields are left out, so their defaults apply. Errors are keyed by field path, or `mcpServers.<row>`. */
export function parseConfigForm(
  value: (path: string) => string,
  servers: McpRow[],
): { ok: true; config: RepoConfigInput } | { ok: false; errors: FormErrors } {
  const raw: Record<string, unknown> = {};
  const errors: FormErrors = {};
  for (const { path, type } of FORM_FIELDS) {
    const text = value(path).trim();
    if (!text) continue;
    const parsed = type === "number" ? Number(text) : type === "lines" ? splitLines(text) : text;
    const [head, tail] = path.split(".") as [string, string?];
    raw[head] = tail ? { ...(raw[head] as object), [tail]: parsed } : parsed;
  }
  const names = servers.map((s) => s.name.trim());
  names.forEach((name, i) => {
    if (!name) errors[`mcpServers.${i}`] = "Enter a name.";
    else if (names.indexOf(name) !== i) errors[`mcpServers.${i}`] = "Another server has this name.";
  });
  if (servers.length) {
    raw.mcpServers = Object.fromEntries(
      servers.map((s, i) => [names[i]!, { url: s.url.trim(), tools: splitLines(s.tools) }]),
    );
  }
  const result = repoConfigSchema.safeParse(raw);
  for (const issue of result.error?.issues ?? []) {
    if (issue.path[0] === "mcpServers") {
      const what = { url: "Enter an https:// address.", tools: "List at least one tool." }[String(issue.path[2])];
      const key = `mcpServers.${names.indexOf(String(issue.path[1]))}`;
      errors[key] ??= what ?? "Use lowercase letters, numbers and single hyphens in the name, up to 32 characters.";
      continue;
    }
    const field = FORM_FIELDS.find((f) => issue.path.join(".").startsWith(f.path));
    errors[field?.path ?? ""] ??= field?.type === "number" ? "Enter a number in the range shown." : issue.message;
  }
  if (Object.keys(errors).length) return { ok: false, errors };
  return { ok: true, config: raw as RepoConfigInput };
}

/** Writes `config` into the yml text. Only values that changed are touched, so comments survive. */
export function updateYaml(text: string, config: RepoConfigInput): string {
  const doc = parseDocument(text);
  const before = (doc.toJS() ?? {}) as RepoConfigInput;
  let changed = false;
  const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
  const set = (path: string[], from: unknown, to: unknown) => {
    if (same(from, to)) return;
    changed = true;
    // A plain value goes into the existing node, which keeps its comment.
    if (to !== undefined) doc.setIn(path, typeof to === "object" ? doc.createNode(to) : to);
    else if (from !== undefined) doc.deleteIn(path);
  };
  for (const { path } of FORM_FIELDS) {
    const keys = path.split(".");
    const at = (c: RepoConfigInput) =>
      keys.reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], c);
    set(keys, at(before), at(config));
  }
  const names = new Set([...Object.keys(before.mcpServers ?? {}), ...Object.keys(config.mcpServers ?? {})]);
  for (const name of names) set(["mcpServers", name], before.mcpServers?.[name], config.mcpServers?.[name]);
  if (!changed) return text;
  for (const key of ["triggers", "prompts", "mcpServers"]) {
    const node = doc.get(key);
    if (isMap(node) && node.items.length === 0) doc.delete(key);
  }
  return doc.toString({ lineWidth: 0 });
}
