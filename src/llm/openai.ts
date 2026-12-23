import OpenAI from "openai";
import type {
  ChatMessage,
  LlmProvider,
  LlmProviderOptions,
  LlmRequest,
  LlmResponse,
  ToolCall,
} from "../plugins/types.js";

type ResponseItem = OpenAI.Responses.ResponseInputItem;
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

const reasoningEffort = ({ thinking, effort }: LlmRequest) => (thinking === "off" ? ("none" as const) : effort);

function toResponseItems(messages: ChatMessage[]): ResponseItem[] {
  return messages.flatMap((m): ResponseItem[] => {
    if (m.role === "user") return [{ role: "user", content: m.content }];
    if (m.role === "tool") {
      return m.results.map((r) => ({
        type: "function_call_output",
        call_id: r.toolCallId,
        output: r.isError ? `Error: ${r.content}` : r.content,
      }));
    }
    // Send our own earlier output back unchanged, encrypted reasoning included.
    if (Array.isArray(m.raw)) return m.raw as ResponseItem[];
    return [
      ...(m.content ? [{ role: "assistant" as const, content: m.content }] : []),
      ...(m.toolCalls ?? []).map((c) => ({
        type: "function_call" as const,
        call_id: c.id,
        name: c.name,
        arguments: JSON.stringify(c.input),
      })),
    ];
  });
}

/**
 * OpenAI's own Responses API. Its newer models support tools only here, not in Chat Completions.
 * The `cache` setting isn't used: OpenAI caches prompts on its own.
 */
async function generateWithResponses(client: OpenAI, request: LlmRequest): Promise<LlmResponse> {
  const effort = reasoningEffort(request);
  // Streamed because a long response can outlast the HTTP timeout otherwise.
  const events = await client.responses.create({
    stream: true,
    store: false,
    model: request.model,
    instructions: request.system,
    input: toResponseItems(request.messages),
    max_output_tokens: request.maxTokens,
    ...(effort ? { reasoning: { effort } } : {}),
    ...(request.tools?.length
      ? {
          tools: request.tools.map((t) => ({
            type: "function" as const,
            name: t.name,
            description: t.description,
            parameters: t.inputSchema,
            strict: false,
          })),
        }
      : {}),
  });
  let response: OpenAI.Responses.Response | undefined;
  for await (const event of events) {
    if (event.type === "error") throw new Error(event.message);
    if (event.type === "response.failed") throw new Error(event.response.error?.message ?? "The model call failed.");
    if (event.type === "response.completed" || event.type === "response.incomplete") response = event.response;
  }
  if (!response) throw new Error("The model's response ended early.");

  const content = response.output.flatMap((item) => (item.type === "message" ? item.content : []));
  const refusal = content.find((c) => c.type === "refusal");
  if (refusal) throw new Error(`The model declined the request: ${refusal.refusal}`);
  const toolCalls: ToolCall[] = response.output.flatMap((item) =>
    item.type === "function_call" ? [{ id: item.call_id, name: item.name, input: parseArguments(item.arguments) }] : [],
  );
  const cutOff = response.incomplete_details?.reason;
  return {
    text: content
      .flatMap((c) => (c.type === "output_text" ? [c.text] : []))
      .join("")
      .trim(),
    toolCalls,
    raw: response.output,
    model: response.model,
    stopReason: cutOff
      ? cutOff === "max_output_tokens"
        ? "max_tokens"
        : "other"
      : toolCalls.length
        ? "tool_use"
        : "end",
    usage: {
      inputTokens: response.usage?.input_tokens ?? 0,
      outputTokens: response.usage?.output_tokens ?? 0,
      cacheReadTokens: response.usage?.input_tokens_details?.cached_tokens ?? 0,
      cacheWriteTokens: response.usage?.input_tokens_details?.cache_write_tokens ?? 0,
    },
  };
}

/**
 * OpenAI and any OpenAI-compatible server (OpenRouter, Ollama, vLLM, LM Studio...).
 * Set baseUrl to point at a compatible server, which is called through Chat Completions.
 */
export function createOpenAiProvider(options: LlmProviderOptions): LlmProvider {
  const client = new OpenAI({
    // Local servers such as Ollama need no key, but the SDK requires a value.
    apiKey: options.apiKey ?? (options.baseUrl ? "not-needed" : undefined),
    ...(options.baseUrl ? { baseURL: options.baseUrl } : {}),
  });

  return {
    name: "openai",
    async generate(request: LlmRequest): Promise<LlmResponse> {
      if (!options.baseUrl) return generateWithResponses(client, request);

      const effort = reasoningEffort(request);
      const completion = await client.chat.completions.create({
        model: request.model,
        messages: toOpenAiMessages(request.system, request.messages),
        max_tokens: request.maxTokens,
        ...(effort ? { reasoning_effort: effort } : {}),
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
