import type { LlmProvider, LlmRequest, LlmResponse, ToolCall } from "../../src/plugins/types.js";

export type Step = { text?: string; toolCalls?: Omit<ToolCall, "id">[]; usage?: [number, number]; cutOff?: boolean };

/** A fake model that plays back a fixed list of responses and records the requests it got. */
export function scriptedLlm(steps: Step[]): LlmProvider & { requests: LlmRequest[] } {
  const requests: LlmRequest[] = [];
  let i = 0;
  return {
    name: "scripted",
    requests,
    async generate(request): Promise<LlmResponse> {
      requests.push(structuredClone(request));
      const step = steps[Math.min(i++, steps.length - 1)]!;
      const toolCalls = (step.toolCalls ?? []).map((c, n) => ({ ...c, id: `call_${i}_${n}` }));
      return {
        text: step.text ?? "",
        toolCalls,
        model: request.model,
        stopReason: step.cutOff ? "max_tokens" : toolCalls.length ? "tool_use" : "end",
        usage: { inputTokens: step.usage?.[0] ?? 100, outputTokens: step.usage?.[1] ?? 10 },
      };
    },
  };
}
