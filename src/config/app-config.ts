import { z } from "zod";

/**
 * Operator settings: how this IssueOrchestrator instance runs. They come from env vars
 * (server mode) or Action inputs (Action mode). Secrets live only here and are
 * never put into prompts, comments or logs.
 */
export const appConfigSchema = z.object({
  provider: z.string().min(1).default("anthropic"),
  /** Key for `provider`. Defaults to the one in `apiKeys`. */
  apiKey: z.string().min(1).optional(),
  /** Keys by provider name. A repo can pick any provider that has one. */
  apiKeys: z.record(z.string(), z.string().min(1).optional()).default({}),
  /** Custom endpoint for `provider`. Never used with another provider's key. */
  baseUrl: z.url().optional(),
  model: z.string().min(1).optional(),
  tracer: z.string().min(1).default("none"),
  sandbox: z.string().min(1).default("local"),
  /** Container image for the repo's commands. The sandbox has its own default. */
  sandboxImage: z.string().min(1).optional(),
  plugins: z.array(z.string().min(1)).default([]),
  /** Names of environment variables that the commands a repo allows may see. */
  commandEnv: z.array(z.string().min(1)).default([]),
});

export type AppConfig = z.infer<typeof appConfigSchema>;

const DEFAULT_MODELS: Record<string, string> = {
  anthropic: "claude-sonnet-5-5",
};

/** The model a repo gets when its config doesn't name one. The operator's model belongs to the operator's provider. */
export function defaultModel(config: AppConfig, provider = config.provider): string | undefined {
  return (provider === config.provider ? config.model : undefined) ?? DEFAULT_MODELS[provider];
}

const blankToUndefined = (value: string | undefined) => (value && value.trim() !== "" ? value.trim() : undefined);

export function splitList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Settings and secrets of IssueOrchestrator itself and of the runner, by name. */
const OWN_VARIABLES = /^(GITHUB_|ACTIONS_|INPUT_|ISSUEORCHESTRATOR_|LANGFUSE_|ANTHROPIC_API_KEY$|OPENAI_API_KEY$)/i;

/** Looks up the variables the operator chose. Errors never include a value, or an entry that may hold one. */
export function pickCommandEnv(names: string[], env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    names.map((name) => {
      if (OWN_VARIABLES.test(name)) {
        throw new Error(
          `${name.split("=")[0]} can't be passed to commands, because IssueOrchestrator or GitHub uses it.`,
        );
      }
      if (!/^\w+$/.test(name)) throw new Error("The command env setting takes only names, separated by commas.");
      const value = env[name];
      if (!value) throw new Error(`The command env setting lists ${name}, but it isn't set or is empty.`);
      return [name, value];
    }),
  );
}

export function appConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return appConfigSchema.parse({
    provider: blankToUndefined(env.ISSUEORCHESTRATOR_PROVIDER),
    apiKey: blankToUndefined(env.ISSUEORCHESTRATOR_API_KEY),
    apiKeys: { anthropic: blankToUndefined(env.ANTHROPIC_API_KEY), openai: blankToUndefined(env.OPENAI_API_KEY) },
    baseUrl: blankToUndefined(env.ISSUEORCHESTRATOR_BASE_URL),
    model: blankToUndefined(env.ISSUEORCHESTRATOR_MODEL),
    tracer: blankToUndefined(env.ISSUEORCHESTRATOR_TRACER),
    sandbox: blankToUndefined(env.ISSUEORCHESTRATOR_SANDBOX),
    sandboxImage: blankToUndefined(env.ISSUEORCHESTRATOR_SANDBOX_IMAGE),
    plugins: splitList(env.ISSUEORCHESTRATOR_PLUGINS),
    commandEnv: splitList(env.ISSUEORCHESTRATOR_COMMAND_ENV),
  });
}
