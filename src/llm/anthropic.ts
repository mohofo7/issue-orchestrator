import Anthropic from "@anthropic-ai/sdk";
import type { LlmProvider, LlmProviderOptions, LlmRequest, LlmResponse } from "../plugins/types.js";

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
        messages: request.messages,
      });
      if (response.stop_reason === "refusal") {
        throw new Error(`The model declined the request (${response.stop_details?.category ?? "no category"}).`);
      }
      const text = response.content
        .flatMap((block) => (block.type === "text" ? [block.text] : []))
        .join("")
        .trim();
      return {
        text,
        model: response.model,
        stopReason: response.stop_reason ?? "unknown",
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
