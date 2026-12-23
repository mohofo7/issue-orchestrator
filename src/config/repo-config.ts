import { parse as parseYaml } from "yaml";
import { z } from "zod";

/** Optional folder in the target repo that holds all its settings. */
export const SETTINGS_DIR = ".orchestrator";
export const REPO_CONFIG_PATH = `${SETTINGS_DIR}/config.yml`;
/** Where the config was up to v0.3. Only used to tell people to move it. */
export const OLD_REPO_CONFIG_PATH = ".github/issueorchestrator.yml";

/**
 * Files the agent never reads or changes, whatever the repo config says. Its own
 * settings are among them, so a steered agent can't propose looser limits for itself.
 */
export const ALWAYS_IGNORED = [
  `${SETTINGS_DIR}/**`,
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

/** Only a name: its key and address come from the operator. */
const provider = z.string().min(1);
const model = z.string().min(1);
/** Off isn't possible on every model. When not set, the model decides. */
const thinking = z.enum(["on", "off"]);
/** How much work the model puts into a response. When not set, the model's own default applies. */
const effort = z.enum(["low", "medium", "high", "xhigh", "max"]);
/** The limit for one model response, thinking included. */
const maxOutputTokens = z.number().int().min(1_000).max(128_000);
/** How long Claude keeps the prompt of the agent loop cached between calls. */
const cache = z.enum(["5m", "1h", "off"]);
/** Glob patterns the agent never reads, on top of the built-in secret patterns. */
const ignorePaths = z.array(z.string().min(1));
/** Shell commands the agent may run, matched exactly (for example "npm test"). */
const allowedCommands = z.array(z.string().min(1)).max(20);
/** Commands that prepare the checkout before the agent starts, such as "npm ci". The agent can't run them. */
const setupCommands = z.array(z.string().min(1)).max(20);
const commandTimeoutSeconds = z.number().int().min(10).max(1800);
const maxIterations = z.number().int().min(1).max(100);
const maxTokensPerRun = z.number().int().min(10_000).max(5_000_000);
const maxCostUsd = z.number().positive().max(50);

/** The only repository tools the spec, split and review steps can have. They read text and code that anyone may have written. */
export const READ_ONLY_TOOLS = ["read_file", "list_files", "search"] as const;

const names = z.array(z.string().min(1));

const agentStep = z
  .object({
    provider,
    model,
    thinking,
    effort,
    maxOutputTokens,
    cache,
    ignorePaths,
    setupCommands,
    allowedCommands,
    commandTimeoutSeconds,
    maxIterations,
    maxTokensPerRun,
    maxCostUsd,
    /** Names from the top-level `mcpServers`. All of them when not set. */
    mcpServers: names,
    /** Names of skills in .orchestrator/skills. All of them when not set. */
    skills: names,
    /** Names of built-in or plugin tools. All of them when not set. */
    tools: names,
  })
  .partial()
  .strict();

const readOnlyStep = agentStep.omit({ setupCommands: true, allowedCommands: true, commandTimeoutSeconds: true });
const readOnlyTools = z.array(z.enum(READ_ONLY_TOOLS));

/** For spec and split. No repository tools by default: the prompt already holds the likely files, so a run stays cheap. */
const planningStep = readOnlyStep.extend({ tools: readOnlyTools.default([]) });

/** No MCP servers by default: a review reads pull requests from anyone, and those tools can send data out. */
const reviewStep = readOnlyStep.extend({ tools: readOnlyTools.optional(), mcpServers: names.default([]) });

/**
 * Per-repo settings, read from .orchestrator/config.yml in the target repo.
 * Every field has a safe default, so a repo with no file works.
 * Unknown keys are rejected so typos don't silently do nothing.
 */
export const repoConfigSchema = z
  .object({
    /** LLM provider. Defaults to the server's or workflow's. */
    provider: provider.optional(),
    /** Model name for the provider. Defaults to the server's model. */
    model: model.optional(),
    thinking: thinking.optional(),
    effort: effort.optional(),
    maxOutputTokens: maxOutputTokens.default(16_000),
    cache: cache.default("5m"),
    /** Labels and commands that trigger IssueOrchestrator. */
    triggers: z
      .object({
        specLabel: z.string().min(1).default("ai:spec"),
        buildLabel: z.string().min(1).default("ai:build"),
        /** Review every new pull request from a branch in this repo, not only when someone comments `/review`. */
        autoReview: z.boolean().default(false),
      })
      .strict()
      .prefault({}),
    setupCommands: setupCommands.default([]),
    allowedCommands: allowedCommands.default([]),
    commandTimeoutSeconds: commandTimeoutSeconds.default(300),
    maxIterations: maxIterations.default(25),
    maxTokensPerRun: maxTokensPerRun.default(1_000_000),
    maxCostUsd: maxCostUsd.default(2),
    ignorePaths: ignorePaths.default([]),
    /** Extra instructions added to the built-in prompts. */
    prompts: z
      .object({
        spec: z.string().max(4000).optional(),
        split: z.string().max(4000).optional(),
        build: z.string().max(4000).optional(),
        /** Defaults to the build instructions. */
        fix: z.string().max(4000).optional(),
        review: z.string().max(4000).optional(),
      })
      .strict()
      .prefault({}),
    /** MCP servers the agent may use, by name (Action mode only): remote ones by URL, local ones by command. */
    mcpServers: z
      .record(
        z
          .string()
          .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase letters, numbers and single hyphens.")
          .max(32),
        z
          .object({
            url: z
              .url()
              .refine((url) => /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1)[:/])/.test(url), {
                error: "Use an https:// address.",
              })
              .optional(),
            /** A program that speaks MCP over stdio. It is started on the runner, without a shell. */
            command: z.string().regex(/^\S+$/, "Use only the program here, and put its arguments in args.").optional(),
            args: z.array(z.string()).optional(),
            /** The only tools the agent may call. */
            tools: z.array(z.string().min(1)).min(1),
          })
          .strict()
          .refine((server) => !server.url !== !server.command, { error: "Set either url or command." })
          .refine((server) => !server.url || !server.args, { error: "args only works with command.", path: ["args"] }),
      )
      .default({}),
    /** Settings for one step. Each one replaces the top-level setting of the same name in that step. */
    steps: z
      .object({
        spec: planningStep.prefault({}),
        split: planningStep.prefault({}),
        build: agentStep.prefault({}),
        fix: agentStep.prefault({}),
        review: reviewStep.prefault({}),
      })
      .strict()
      .prefault({}),
  })
  .strict()
  .superRefine((config, ctx) => {
    for (const [step, own] of Object.entries(config.steps)) {
      // The shared model's name may mean nothing to another provider.
      if (own.provider && !own.model) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", step, "model"],
          message: "Set a model for this step too, because it sets a provider.",
        });
      }
      const unknown = own.mcpServers?.filter((name) => !Object.hasOwn(config.mcpServers, name));
      if (unknown?.length) {
        ctx.addIssue({
          code: "custom",
          path: ["steps", step, "mcpServers"],
          message: `Not listed in mcpServers: ${unknown.join(", ")}.`,
        });
      }
    }
  });

export type RepoConfig = z.infer<typeof repoConfigSchema>;

/** The settings one step runs with. */
export type StepConfig = RepoConfig & {
  /** The only skills the agent may load. All of them when not set. */
  skills?: string[];
  /** The only built-in and plugin tools the agent gets. All the step can have when not set. */
  tools?: string[];
};

/** Settings from the repo config. A provider that can't apply one may ignore it, except `maxTokens`. */
export interface ModelSettings {
  /** The limit for this response, thinking included. */
  maxTokens: number;
  /** Not set: the model's default. */
  thinking?: "on" | "off";
  /** Not set: the model's default. */
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  /** How long to cache the prompt. Not set: don't ask for caching. */
  cache?: "5m" | "1h" | "off";
}

/** The settings every model call of a step uses. Caching is separate: it only helps the agent loop. */
export const modelSettings = ({ thinking, effort, maxOutputTokens }: RepoConfig): ModelSettings => ({
  maxTokens: maxOutputTokens,
  thinking,
  effort,
});

export const defaultRepoConfig: RepoConfig = repoConfigSchema.parse({});

/** Applies a step's own settings over the shared ones. Commands from plugins have no step, so they get the shared ones. */
export function configForStep(config: RepoConfig, step: string): StepConfig {
  if (!Object.hasOwn(config.steps, step)) return config;
  const { mcpServers, ...own }: RepoConfig["steps"]["build"] = config.steps[step as keyof RepoConfig["steps"]];
  return {
    ...config,
    ...own,
    mcpServers: mcpServers
      ? Object.fromEntries(Object.entries(config.mcpServers).filter(([name]) => mcpServers.includes(name)))
      : config.mcpServers,
  };
}

export type ParsedRepoConfig = { ok: true; config: RepoConfig } | { ok: false; error: string };

/** Parses the YAML text of .orchestrator/config.yml. `null` means the file doesn't exist. */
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
