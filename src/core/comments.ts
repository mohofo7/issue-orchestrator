import type { TokenUsage } from "../plugins/types.js";

/** Hidden markers let later steps find IssuePilot's own comments. */
export const SPEC_MARKER = "<!-- issuepilot:spec -->";

export interface RunStats {
  model: string;
  usage: TokenUsage;
  costUsd?: number;
  durationMs: number;
  traceUrl?: string;
}

export function formatFooter(stats: RunStats): string {
  const parts = [
    `model \`${stats.model}\``,
    `${stats.usage.inputTokens.toLocaleString("en-US")} in / ${stats.usage.outputTokens.toLocaleString("en-US")} out tokens`,
    stats.costUsd !== undefined ? `~$${stats.costUsd.toFixed(4)}` : undefined,
    `${(stats.durationMs / 1000).toFixed(1)}s`,
    stats.traceUrl ? `[trace](${stats.traceUrl})` : undefined,
  ].filter(Boolean);
  return `<sub>IssuePilot · ${parts.join(" · ")}</sub>`;
}

export function formatError(what: string, error: unknown, traceUrl?: string): string {
  const message = error instanceof Error ? error.message : String(error);
  return [
    `IssuePilot couldn't ${what}.`,
    "",
    "```",
    message.slice(0, 1000),
    "```",
    traceUrl ? `\n<sub>[trace](${traceUrl})</sub>` : "",
  ].join("\n");
}
