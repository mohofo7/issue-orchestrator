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
  plugins: z.array(z.string().min(1)).default([]),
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

export function appConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AppConfig {
  return appConfigSchema.parse({
    provider: blankToUndefined(env.ISSUEORCHESTRATOR_PROVIDER),
    apiKey: blankToUndefined(env.ISSUEORCHESTRATOR_API_KEY),
    apiKeys: { anthropic: blankToUndefined(env.ANTHROPIC_API_KEY), openai: blankToUndefined(env.OPENAI_API_KEY) },
    baseUrl: blankToUndefined(env.ISSUEORCHESTRATOR_BASE_URL),
    model: blankToUndefined(env.ISSUEORCHESTRATOR_MODEL),
    tracer: blankToUndefined(env.ISSUEORCHESTRATOR_TRACER),
    sandbox: blankToUndefined(env.ISSUEORCHESTRATOR_SANDBOX),
    plugins: splitList(env.ISSUEORCHESTRATOR_PLUGINS),
  });
}
