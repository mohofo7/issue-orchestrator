import OpenAI from "openai";
import type {
  ChatMessage,
  LlmProvider,
  LlmProviderOptions,
  LlmRequest,
  LlmResponse,
  ToolCall,
} from "../plugins/types.js";

type OpenAiMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;

function toOpenAiMessages(system: string, messages: ChatMessage[]): OpenAiMessage[] {
  const out: OpenAiMessage[] = [{ role: "system", content: system }];
  for (const m of messages) {
    if (m.role === "user") out.push({ role: "user", content: m.content });
    else if (m.role === "tool") {
      for (const r of m.results) {
        out.push({ role: "tool", tool_call_id: r.toolCallId, content: r.isError ? `Error: ${r.content}` : r.content });
      }
    } else {
      out.push({
        role: "assistant",
        content: m.content || null,
        ...(m.toolCalls?.length
          ? {
              tool_calls: m.toolCalls.map((c) => ({
                id: c.id,
                type: "function" as const,
                function: { name: c.name, arguments: JSON.stringify(c.input) },
              })),
            }
          : {}),
      });
    }
  }
  return out;
}

function parseArguments(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // Returned to the model as a validation error by the agent loop.
    return { __invalidJson: text };
  }
}

const STOP_REASONS: Record<string, LlmResponse["stopReason"]> = {
  stop: "end",
  tool_calls: "tool_use",
  function_call: "tool_use",
  length: "max_tokens",
};

/**
 * OpenAI and any OpenAI-compatible server (OpenRouter, Ollama, vLLM, LM Studio...).
 * Set baseUrl to point at a compatible server.
 */
export function createOpenAiProvider(options: LlmProviderOptions): LlmProvider {
  const client = new OpenAI({
    // Local servers such as Ollama need no key, but the SDK requires a value.
    apiKey: options.apiKey ?? (options.baseUrl ? "not-needed" : undefined),
    ...(options.baseUrl ? { baseURL: options.baseUrl } : {}),
  });
  const isOfficialApi = !options.baseUrl;

  return {
    name: "openai",
    async generate(request: LlmRequest): Promise<LlmResponse> {
      const completion = await client.chat.completions.create({
        model: request.model,
        messages: toOpenAiMessages(request.system, request.messages),
        // OpenAI's own API wants max_completion_tokens; most compatible servers still read max_tokens.
        ...(isOfficialApi ? { max_completion_tokens: request.maxTokens } : { max_tokens: request.maxTokens }),
        // `cache` isn't used here: OpenAI caches prompts on its own.
        ...(request.thinking === "off"
          ? { reasoning_effort: "none" as const }
          : request.effort
            ? { reasoning_effort: request.effort }
            : {}),
        ...(request.tools?.length
          ? {
              tools: request.tools.map((t) => ({
                type: "function" as const,
                function: { name: t.name, description: t.description, parameters: t.inputSchema },
              })),
            }
          : {}),
      });
      const choice = completion.choices[0];
      if (!choice) throw new Error("The model returned no choices.");
      const toolCalls: ToolCall[] = (choice.message.tool_calls ?? []).flatMap((c) =>
        c.type === "function" ? [{ id: c.id, name: c.function.name, input: parseArguments(c.function.arguments) }] : [],
      );
      return {
        text: (choice.message.content ?? "").trim(),
        toolCalls,
        model: completion.model,
        stopReason: toolCalls.length ? "tool_use" : (STOP_REASONS[choice.finish_reason] ?? "other"),
        usage: {
          inputTokens: completion.usage?.prompt_tokens ?? 0,
          outputTokens: completion.usage?.completion_tokens ?? 0,
          cacheReadTokens: completion.usage?.prompt_tokens_details?.cached_tokens ?? 0,
          cacheWriteTokens: completion.usage?.prompt_tokens_details?.cache_write_tokens ?? 0,
        },
      };
    },
  };
}
