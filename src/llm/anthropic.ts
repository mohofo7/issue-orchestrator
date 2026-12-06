import Anthropic from "@anthropic-ai/sdk";
import type {
  ChatMessage,
  LlmProvider,
  LlmProviderOptions,
  LlmRequest,
  LlmResponse,
  ToolCall,
} from "../plugins/types.js";

function toAnthropicMessages(messages: ChatMessage[]): Anthropic.MessageParam[] {
  return messages.map((m): Anthropic.MessageParam => {
    if (m.role === "user") return { role: "user", content: m.content };
    if (m.role === "tool") {
      return {
        role: "user",
        content: m.results.map((r) => ({
          type: "tool_result" as const,
          tool_use_id: r.toolCallId,
          content: r.content,
          is_error: r.isError,
        })),
      };
    }
    // Send our own earlier responses back unchanged, thinking blocks included.
    if (Array.isArray(m.raw)) return { role: "assistant", content: m.raw as Anthropic.ContentBlockParam[] };
    const content: Anthropic.ContentBlockParam[] = [];
    if (m.content) content.push({ type: "text", text: m.content });
    for (const call of m.toolCalls ?? []) {
      content.push({ type: "tool_use", id: call.id, name: call.name, input: call.input });
    }
    return { role: "assistant", content };
  });
}

const STOP_REASONS: Record<string, LlmResponse["stopReason"]> = {
  end_turn: "end",
  stop_sequence: "end",
  tool_use: "tool_use",
  max_tokens: "max_tokens",
};

export function createAnthropicProvider(options: LlmProviderOptions): LlmProvider {
  // With no apiKey the SDK falls back to ANTHROPIC_API_KEY and other standard credentials.
  const client = new Anthropic({
    ...(options.apiKey ? { apiKey: options.apiKey } : {}),
    ...(options.baseUrl ? { baseURL: options.baseUrl } : {}),
  });

  return {
    name: "anthropic",
    async generate(request: LlmRequest): Promise<LlmResponse> {
      const response = await client.messages.create({
        model: request.model,
        max_tokens: request.maxTokens,
        system: request.system,
        messages: toAnthropicMessages(request.messages),
        ...(request.tools?.length
          ? {
              tools: request.tools.map((t) => ({
                name: t.name,
                description: t.description,
                input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
              })),
            }
          : {}),
      });
      if (response.stop_reason === "refusal") {
        throw new Error(`The model declined the request (${response.stop_details?.category ?? "no category"}).`);
      }
      const text = response.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("")
        .trim();
      const toolCalls: ToolCall[] = response.content.flatMap((block) =>
        block.type === "tool_use" ? [{ id: block.id, name: block.name, input: block.input }] : [],
      );
      return {
        text,
        toolCalls,
        raw: response.content,
        model: response.model,
        stopReason: STOP_REASONS[response.stop_reason ?? ""] ?? "other",
        usage: {
          inputTokens:
            response.usage.input_tokens +
            (response.usage.cache_read_input_tokens ?? 0) +
            (response.usage.cache_creation_input_tokens ?? 0),
          outputTokens: response.usage.output_tokens,
        },
      };
    },
  };
}
