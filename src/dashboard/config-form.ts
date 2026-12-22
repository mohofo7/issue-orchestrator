/** Turns the config form into the same object a repo's yml would hold, and back. */
import { type RepoConfigInput, repoConfigSchema } from "../config/repo-config.js";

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

export const FORM_FIELDS = [...CONFIG_FIELDS, ...PROMPT_FIELDS];

/** The value at `path` as form text, or undefined when it isn't set. */
export function fieldText(config: RepoConfigInput, path: string): string | undefined {
  const value = path
    .split(".")
    .reduce<unknown>((at, key) => (at as Record<string, unknown> | undefined)?.[key], config);
  if (value === undefined) return undefined;
  return Array.isArray(value) ? value.join("\n") : String(value);
}

export const splitLines = (text: string) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

export type FormErrors = Record<string, string>;

/** Blank fields are left out, so the next layer down decides them. */
export function parseConfigForm(
  form: URLSearchParams,
): { ok: true; config: RepoConfigInput } | { ok: false; errors: FormErrors } {
  const raw: Record<string, unknown> = {};
  for (const { path, type } of FORM_FIELDS) {
    const text = (form.get(path) ?? "").replaceAll("\r\n", "\n").trim();
    if (!text) continue;
    const value = type === "number" ? Number(text) : type === "lines" ? splitLines(text) : text;
    const [head, tail] = path.split(".") as [string, string?];
    if (tail) raw[head] = { ...(raw[head] as object), [tail]: value };
    else raw[head] = value;
  }
  const result = repoConfigSchema.safeParse(raw);
  if (result.success) return { ok: true, config: raw as RepoConfigInput };
  const errors: FormErrors = {};
  for (const issue of result.error.issues) {
    const field = FORM_FIELDS.find((f) => issue.path.join(".").startsWith(f.path));
    errors[field?.path ?? ""] ??= field?.type === "number" ? "Enter a number in the range shown." : issue.message;
  }
  return { ok: false, errors };
}
