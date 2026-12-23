import { parse as parseYaml } from "yaml";
import { z } from "zod";

export const REPO_CONFIG_PATH = ".github/issueorchestrator.yml";

/**
 * Files the agent never reads or changes, whatever the repo config says. Its own
 * config is one of them, so a steered agent can't propose looser limits for itself.
 */
export const ALWAYS_IGNORED = [
  REPO_CONFIG_PATH,
  ".env",
  ".env.*",
  "**/.env",
  "**/.env.*",
  "**/*.pem",
  "**/*.key",
  "**/id_rsa*",
  ".git/**",
  "**/node_modules/**",
];

/**
 * Per-repo settings, read from .github/issueorchestrator.yml in the target repo.
 * Every field has a safe default, so a repo with no file works.
 * Unknown keys are rejected so typos don't silently do nothing.
 */
export const repoConfigSchema = z
  .object({
    /** Model name for the configured provider. Defaults to the server's model. */
    model: z.string().min(1).optional(),
    /** Labels and commands that trigger IssueOrchestrator. */
    triggers: z
      .object({
        specLabel: z.string().min(1).default("ai:spec"),
        buildLabel: z.string().min(1).default("ai:build"),
      })
      .strict()
      .prefault({}),
    /** Shell commands the agent may run, matched exactly (for example "npm test"). */
    allowedCommands: z.array(z.string().min(1)).max(20).default([]),
    commandTimeoutSeconds: z.number().int().min(10).max(1800).default(300),
    maxIterations: z.number().int().min(1).max(100).default(25),
    maxTokensPerRun: z.number().int().min(10_000).max(5_000_000).default(1_000_000),
    maxCostUsd: z.number().positive().max(50).default(2),
    /** Glob patterns the agent never reads, on top of the built-in secret patterns. */
    ignorePaths: z.array(z.string().min(1)).default([]),
    /** Extra instructions added to the built-in prompts. */
    prompts: z
      .object({
        spec: z.string().max(4000).optional(),
        build: z.string().max(4000).optional(),
      })
      .strict()
      .prefault({}),
    /** Remote MCP servers the agent may use, by name (Action mode only). */
    mcpServers: z
      .record(
        z
          .string()
          .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase letters, numbers and single hyphens.")
          .max(32),
        z
          .object({
            url: z.url().refine((url) => /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])/.test(url), {
              error: "Use an https:// address.",
            }),
            /** The only tools the agent may call. */
            tools: z.array(z.string().min(1)).min(1),
          })
          .strict(),
      )
      .default({}),
  })
  .strict();

/** What a person writes in the file: every field may be missing. */
export type RepoConfigInput = z.input<typeof repoConfigSchema>;
export type RepoConfig = z.infer<typeof repoConfigSchema>;

export const defaultRepoConfig: RepoConfig = repoConfigSchema.parse({});

export type ParsedRepoConfig = { ok: true; config: RepoConfig } | { ok: false; error: string };

/** Parses the YAML text of .github/issueorchestrator.yml. `null` means the file doesn't exist. */
export function parseRepoConfig(text: string | null): ParsedRepoConfig {
  if (text === null || text.trim() === "") return { ok: true, config: defaultRepoConfig };
  let raw: unknown;
  try {
    raw = parseYaml(text);
  } catch (err) {
    return { ok: false, error: `Invalid YAML: ${(err as Error).message}` };
  }
  const result = repoConfigSchema.safeParse(raw ?? {});
  if (!result.success) return { ok: false, error: z.prettifyError(result.error) };
  return { ok: true, config: result.data };
}
