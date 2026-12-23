import type { ModelSettings, TokenUsage } from "../plugins/types.js";

interface Price {
  input: number;
  output: number;
  cacheRead: number;
  /** Prompts with more input tokens than this cost `factor` times as much. */
  long?: { above: number; factor: number };
}

/** USD per million tokens. Unknown models get no cost estimate. */
const PRICES: Record<string, Price> = {
  "claude-fable-5-2": { input: 8, output: 40, cacheRead: 0.2 },
  "claude-opus-5-6": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-opus-5-5": { input: 4, output: 20, cacheRead: 0.2 },
  "claude-sonnet-5-6": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-sonnet-5-5": { input: 2, output: 10, cacheRead: 0.1 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5, cacheRead: 0.01, long: { above: 100_000, factor: 5 } },
};

/** The cost of one model call. Writing to the cache costs more than plain input, and more again for an hour. */
export function estimateCostUsd(model: string, usage: TokenUsage, cache?: ModelSettings["cache"]): number | undefined {
  const price = PRICES[model];
  if (!price) return undefined;
  const { inputTokens, outputTokens, cacheReadTokens = 0, cacheWriteTokens = 0 } = usage;
  const factor = price.long && inputTokens > price.long.above ? price.long.factor : 1;
  const total =
    (inputTokens - cacheReadTokens - cacheWriteTokens) * price.input +
    cacheReadTokens * price.cacheRead +
    cacheWriteTokens * price.input * (cache === "1h" ? 2 : 1.25) +
    outputTokens * price.output;
  return (total * factor) / 1_000_000;
}
