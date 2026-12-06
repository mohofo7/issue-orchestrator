import OpenAI from "openai";
import type { LlmProvider, LlmProviderOptions, LlmRequest, LlmResponse } from "../plugins/types.js";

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
        messages: [{ role: "system", content: request.system }, ...request.messages],
        // OpenAI's own API wants max_completion_tokens; most compatible servers still read max_tokens.
        ...(isOfficialApi ? { max_completion_tokens: request.maxTokens } : { max_tokens: request.maxTokens }),
      });
      const choice = completion.choices[0];
      if (!choice) throw new Error("The model returned no choices.");
      return {
        text: (choice.message.content ?? "").trim(),
        model: completion.model,
        stopReason: choice.finish_reason,
        usage: {
          inputTokens: completion.usage?.prompt_tokens ?? 0,
          outputTokens: completion.usage?.completion_tokens ?? 0,
        },
      };
    },
  };
}
