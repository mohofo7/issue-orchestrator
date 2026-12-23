import { LangfuseSpanProcessor } from "@langfuse/otel";
import { setLangfuseTracerProvider, startObservation } from "@langfuse/tracing";
import { BasicTracerProvider } from "@opentelemetry/sdk-trace-base";
import type { LlmRequest, LlmResponse, Trace, Tracer } from "../plugins/types.js";

export interface LangfuseOptions {
  publicKey: string;
  secretKey: string;
  /** Defaults to Langfuse Cloud (EU). */
  baseUrl?: string;
  /** Used to build trace links. Looked up from the API when not set. */
  projectId?: string;
}

const DEFAULT_BASE_URL = "https://cloud.langfuse.com";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Langfuse keys come from env vars, the same names the Langfuse SDKs use. */
export function langfuseOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): LangfuseOptions {
  const publicKey = env.LANGFUSE_PUBLIC_KEY?.trim();
  const secretKey = env.LANGFUSE_SECRET_KEY?.trim();
  if (!publicKey || !secretKey) {
    throw new Error("The langfuse tracer needs LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY.");
  }
  return {
    publicKey,
    secretKey,
    baseUrl: env.LANGFUSE_BASE_URL?.trim() || undefined,
    projectId: env.LANGFUSE_PROJECT_ID?.trim() || undefined,
  };
}

/**
 * One Langfuse trace per run: a root "agent" observation, one child per step,
 * tool call and model call, with token usage, cost, latency and errors.
 */
export function createLangfuseTracer(options: LangfuseOptions): Tracer {
  const baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const processor = new LangfuseSpanProcessor({
    publicKey: options.publicKey,
    secretKey: options.secretKey,
    baseUrl,
    // Runs are short and Action mode exits right after, so don't hold spans in a batch.
    exportMode: "immediate",
  });
  // A private provider, so IssueOrchestrator doesn't take over the host app's global OpenTelemetry setup.
  setLangfuseTracerProvider(new BasicTracerProvider({ spanProcessors: [processor] }));

  let projectId: Promise<string | undefined> | undefined = options.projectId
    ? Promise.resolve(options.projectId)
    : undefined;
  const lookupProjectId = async (): Promise<string | undefined> => {
    const auth = Buffer.from(`${options.publicKey}:${options.secretKey}`).toString("base64");
    const res = await fetch(`${baseUrl}/api/public/projects`, { headers: { authorization: `Basic ${auth}` } });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { data?: { id: string }[] };
    return body.data?.[0]?.id;
  };

  return {
    name: "langfuse",
    async startTrace(name, metadata): Promise<Trace> {
      const root = startObservation(name, { input: metadata, metadata }, { asType: "agent" });
      projectId ??= lookupProjectId().catch(() => undefined);
      const project = await projectId;
      const parent = () => root.otelSpan.spanContext();

      return {
        url: project ? `${baseUrl}/project/${project}/traces/${root.traceId}` : undefined,

        async span(spanName, fn, input) {
          const isTool = spanName.startsWith("tool:");
          const obs = isTool
            ? startObservation(spanName, { input }, { asType: "tool", parentSpanContext: parent() })
            : startObservation(spanName, { input }, { parentSpanContext: parent() });
          try {
            const output = await fn();
            // Tool results are what the model saw; other step outputs can be large objects, so skip them.
            if (isTool) obs.update({ output });
            return output;
          } catch (error) {
            obs.update({ level: "ERROR", statusMessage: errorText(error) });
            throw error;
          } finally {
            obs.end();
          }
        },

        generation(genName: string, request: LlmRequest, response: LlmResponse, costUsd, startedAt) {
          const { inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0 } = response.usage;
          const gen = startObservation(
            genName,
            {
              model: response.model,
              input: [{ role: "system", content: request.system }, ...request.messages],
              output: { text: response.text, toolCalls: response.toolCalls },
              // Langfuse adds these up, so cached tokens must not be in `input` too.
              usageDetails: {
                input: inputTokens - cacheReadTokens - cacheWriteTokens,
                output: outputTokens,
                ...(cacheReadTokens ? { cache_read_input_tokens: cacheReadTokens } : {}),
                ...(cacheWriteTokens ? { cache_creation_input_tokens: cacheWriteTokens } : {}),
              },
              ...(costUsd !== undefined ? { costDetails: { total: costUsd } } : {}),
              metadata: {
                stopReason: response.stopReason,
                maxTokens: request.maxTokens,
                ...(request.thinking ? { thinking: request.thinking } : {}),
                ...(request.effort ? { effort: request.effort } : {}),
                ...(request.cache ? { cache: request.cache } : {}),
              },
            },
            { asType: "generation", parentSpanContext: parent(), startTime: startedAt },
          );
          gen.end();
        },

        async end({ output, error }) {
          root.update(error === undefined ? { output } : { output, level: "ERROR", statusMessage: errorText(error) });
          root.end();
          await processor.forceFlush();
        },
      };
    },
  };
}
