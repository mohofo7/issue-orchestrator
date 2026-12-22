import { z } from "zod";

/**
 * Operator settings: how this IssueOrchestrator instance runs. They come from env vars
 * (server mode) or Action inputs (Action mode). Secrets live only here and are
 * never put into prompts, comments or logs.
 */
export const appConfigSchema = z.object({
  provider: z.string().min(1).default("anthropic"),
  apiKey: z.string().min(1).optional(),
  baseUrl: z.url().optional(),
  model: z.string().min(1).optional(),
  tracer: z.string().min(1).default("none"),
  sandbox: z.string().min(1).default("local"),
  plugins: z.array(z.string().min(1)).default([]),
  /** Where the dashboard keeps its settings. Server mode only. */
  settings: z.object({ databaseUrl: z.string().min(1), secret: z.string().min(32) }).optional(),
});

export type AppConfig = z.infer<typeof appConfigSchema>;

const DEFAULT_MODELS: Record<string, string> = {
  anthropic: "claude-sonnet-5-5",
};

/** The model a repo gets when its config doesn't name one. */
export function defaultModel(config: AppConfig): string {
  const model = config.model ?? DEFAULT_MODELS[config.provider];
  if (!model) {
    throw new Error(`No default model for provider "${config.provider}". Set ISSUEORCHESTRATOR_MODEL.`);
  }
  return model;
}

const blankToUndefined = (value: string | undefined) => (value && value.trim() !== "" ? value.trim() : undefined);

export function splitList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function appConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const provider = blankToUndefined(env.ISSUEORCHESTRATOR_PROVIDER) ?? "anthropic";
  const apiKey =
    blankToUndefined(env.ISSUEORCHESTRATOR_API_KEY) ??
    (provider === "anthropic" ? blankToUndefined(env.ANTHROPIC_API_KEY) : undefined) ??
    (provider === "openai" ? blankToUndefined(env.OPENAI_API_KEY) : undefined);
  return appConfigSchema.parse({
    provider,
    apiKey,
    baseUrl: blankToUndefined(env.ISSUEORCHESTRATOR_BASE_URL),
    model: blankToUndefined(env.ISSUEORCHESTRATOR_MODEL),
    tracer: blankToUndefined(env.ISSUEORCHESTRATOR_TRACER),
    sandbox: blankToUndefined(env.ISSUEORCHESTRATOR_SANDBOX),
    plugins: splitList(env.ISSUEORCHESTRATOR_PLUGINS),
  });
}
