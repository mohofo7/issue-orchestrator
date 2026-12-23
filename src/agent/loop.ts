import { estimateCostUsd } from "../llm/pricing.js";
import type { ChatMessage, LlmProvider, ModelSettings, TokenUsage, ToolResult, Trace } from "../plugins/types.js";
import { type AgentTool, type ToolContext, ToolError, toToolSpec } from "./tools.js";

export interface AgentLimits {
  maxIterations: number;
  maxTokens: number;
  maxCostUsd: number;
}

export interface AgentRun {
  /** The model's final message, or a note on why it stopped. */
  summary: string;
  stoppedBy: "done" | "max_iterations" | "max_tokens" | "max_cost" | "max_output";
  iterations: number;
  toolCalls: number;
  usage: TokenUsage;
  /** Undefined when the model's price is unknown. */
  costUsd?: number;
}

export interface AgentOptions {
  llm: LlmProvider;
  model: string;
  settings: ModelSettings;
  system: string;
  task: string;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools: AgentTool<any>[];
  toolContext: ToolContext;
  limits: AgentLimits;
  trace: Trace;
}

const CUT_OFF =
  "Not run: your response hit the output limit, so its tool calls may be incomplete. Make fewer or smaller calls at a time.";

/**
 * The agent loop: ask the model, run the tools it calls, repeat until it stops
 * calling tools or a hard limit is reached. Limits are checked after every model
 * call, so one call can go over by at most its own size.
 */
export async function runAgent(options: AgentOptions): Promise<AgentRun> {
  const { llm, model, settings, tools, toolContext, limits, trace } = options;
  const specs = tools.map(toToolSpec);
  const byName = new Map(tools.map((t) => [t.name, t]));
  const messages: ChatMessage[] = [{ role: "user", content: options.task }];
  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  let costUsd: number | undefined = 0;
  let toolCalls = 0;

  const result = (summary: string, stoppedBy: AgentRun["stoppedBy"], iterations: number): AgentRun => ({
    summary,
    stoppedBy,
    iterations,
    toolCalls,
    usage,
    ...(costUsd !== undefined ? { costUsd } : {}),
  });

  for (let i = 1; i <= limits.maxIterations; i++) {
    const request = { model, system: options.system, messages, tools: specs, ...settings };
    const startedAt = new Date();
    const response = await llm.generate(request);
    usage.inputTokens += response.usage.inputTokens;
    usage.outputTokens += response.usage.outputTokens;
    usage.cacheReadTokens = (usage.cacheReadTokens ?? 0) + (response.usage.cacheReadTokens ?? 0);
    usage.cacheWriteTokens = (usage.cacheWriteTokens ?? 0) + (response.usage.cacheWriteTokens ?? 0);
    const stepCost = estimateCostUsd(model, response.usage, settings.cache);
    costUsd = costUsd === undefined || stepCost === undefined ? undefined : costUsd + stepCost;
    trace.generation(`llm:${i}`, request, response, stepCost, startedAt);

    messages.push({ role: "assistant", content: response.text, toolCalls: response.toolCalls, raw: response.raw });
    const cutOff = response.stopReason === "max_tokens";
    if (response.toolCalls.length === 0) return result(response.text, cutOff ? "max_output" : "done", i);

    if (usage.inputTokens + usage.outputTokens > limits.maxTokens) {
      return result(`Stopped: used more than ${limits.maxTokens.toLocaleString("en-US")} tokens.`, "max_tokens", i);
    }
    if (costUsd !== undefined && costUsd > limits.maxCostUsd) {
      return result(`Stopped: cost passed the $${limits.maxCostUsd} limit.`, "max_cost", i);
    }

    const results: ToolResult[] = [];
    for (const call of response.toolCalls) {
      toolCalls++;
      const tool = byName.get(call.name);
      const output = await trace.span(
        `tool:${call.name}`,
        async (): Promise<{ content: string; isError: boolean }> => {
          // The last call may be missing part of its input, such as half a file.
          if (cutOff) return { content: CUT_OFF, isError: true };
          if (!tool) return { content: `Unknown tool "${call.name}".`, isError: true };
          const parsed = tool.schema.safeParse(call.input);
          if (!parsed.success) return { content: `Invalid input: ${parsed.error.message}`, isError: true };
          try {
            return { content: await tool.run(parsed.data, toolContext), isError: false };
          } catch (err) {
            const message = err instanceof ToolError ? err.message : `Tool failed: ${(err as Error).message}`;
            return { content: message, isError: true };
          }
        },
        call.input,
      );
      results.push({ toolCallId: call.id, ...output });
    }
    messages.push({ role: "tool", results });
  }

  return result(
    `Stopped: reached the limit of ${limits.maxIterations} iterations.`,
    "max_iterations",
    limits.maxIterations,
  );
}
