import type { TokenUsage } from "../plugins/types.js";

/** Hidden markers let later steps find IssueOrchestrator's own comments. */
export const SPEC_MARKER = "<!-- issueorchestrator:spec -->";
export const SPLIT_MARKER = "<!-- issueorchestrator:split -->";
/** Ends every inline comment of a review, so `/fix all` can find them. */
export const FINDING_MARKER = "<!-- issueorchestrator:finding -->";
export const SPEC_HEADING = "### 🧭 IssueOrchestrator spec";

export interface RunStats {
  model: string;
  usage: TokenUsage;
  costUsd?: number;
  durationMs: number;
  traceUrl?: string;
}

export function formatFooter(stats: RunStats): string {
  const cached = stats.usage.cacheReadTokens;
  const parts = [
    `model \`${stats.model}\``,
    `${stats.usage.inputTokens.toLocaleString("en-US")} in${cached ? ` (${cached.toLocaleString("en-US")} cached)` : ""} / ${stats.usage.outputTokens.toLocaleString("en-US")} out tokens`,
    stats.costUsd !== undefined ? `~$${stats.costUsd.toFixed(4)}` : undefined,
    `${(stats.durationMs / 1000).toFixed(1)}s`,
    stats.traceUrl ? `[trace](${stats.traceUrl})` : undefined,
  ].filter(Boolean);
  return `<sub>IssueOrchestrator · ${parts.join(" · ")}</sub>`;
}

export function formatError(what: string, error: unknown, traceUrl?: string): string {
  const message = error instanceof Error ? error.message : String(error);
  return [
    `IssueOrchestrator couldn't ${what}.`,
    "",
    "```",
    message.slice(0, 1000),
    "```",
    traceUrl ? `\n<sub>[trace](${traceUrl})</sub>` : "",
  ].join("\n");
}
