import { z } from "zod";
import type { AgentRun } from "../agent/loop.js";
import { type AgentTool, pickTools, ToolError } from "../agent/tools.js";
import { READ_ONLY_TOOLS } from "../config/repo-config.js";
import { FINDING_MARKER, formatFooter } from "../core/comments.js";
import { type ChangedFile, numberPatch } from "../core/diff.js";
import type { IssueOrchestratorEvent } from "../core/events.js";
import { checkoutPullRequest } from "../core/git.js";
import { makeIgnoreMatcher } from "../core/repo-context.js";
import { runStepAgent } from "../core/step-agent.js";
import type { PullRequest, ReviewComment } from "../github/client.js";
import type { Command, CommandContext } from "../plugins/types.js";
import { BRANCH_PREFIX } from "./build.js";
import { REVIEW_SYSTEM_PROMPT, reviewTaskPrompt } from "../prompts/review.js";

const MAX_DIFF_CHARS = 200_000;

export const NOTHING_TO_REVIEW = "There is nothing to review: every changed file is ignored.";

const STOP_NOTES: Record<AgentRun["stoppedBy"], string> = {
  done: "",
  max_iterations: "⚠️ The review hit the iteration limit, so it may be incomplete.",
  max_tokens: "⚠️ The review hit the token limit, so it may be incomplete.",
  max_cost: "⚠️ The review hit the cost limit, so it may be incomplete.",
  max_output: "⚠️ A model response hit `maxOutputTokens`, so this review may be incomplete.",
};

/** The text after `/review`, or null when the comment doesn't start with `/review`. */
export function parseReviewRequest(body: string): string | null {
  const match = body.trim().match(/^\/review(?:\s+([\s\S]*))?$/);
  return match ? (match[1] ?? "").trim() : null;
}

/** The diff as prompt text, and the lines of each file that can take a comment. */
function describeDiff(files: ChangedFile[]): { text: string; lines: Map<string, Set<number>> } {
  const lines = new Map<string, Set<number>>();
  let total = 0;
  const text = files.map(({ path, status, patch }) => {
    const numbered = patch ? numberPatch(patch) : null;
    lines.set(path, numbered?.lines ?? new Set());
    if (!numbered || total + numbered.text.length > MAX_DIFF_CHARS) {
      return `### ${path} (${status})\n(diff not shown: read the file instead)`;
    }
    total += numbered.text.length;
    return `### ${path} (${status})\n${numbered.text}`;
  });
  return { text: text.join("\n\n"), lines };
}

/** Collects comments for one review. Checks the line here, because GitHub rejects the whole review over one bad line. */
function addCommentTool(
  lines: Map<string, Set<number>>,
  comments: ReviewComment[],
): AgentTool<z.ZodObject<{ path: z.ZodString; line: z.ZodNumber; body: z.ZodString }>> {
  return {
    name: "add_comment",
    description: "Add an inline review comment on a numbered line of the diff. Posted with the review when you finish.",
    schema: z.object({ path: z.string().min(1), line: z.number().int().min(1), body: z.string().min(1).max(4000) }),
    async run({ path, line, body }) {
      if (!lines.get(path)?.has(line)) {
        throw new ToolError(`Line ${line} of "${path}" is not in the diff. Pick a numbered line, or use the summary.`);
      }
      comments.push({ path, line, body: `${body}\n\n${FINDING_MARKER}` });
      return "Comment added.";
    },
  };
}

/** Reviews a pull request and posts the result, with its inline comments. Returns null when every changed file is ignored. */
export async function reviewPullRequest(
  ctx: CommandContext,
  pr: PullRequest,
  request: string,
): Promise<{ run: AgentRun; comments: ReviewComment[] } | null> {
  const { config, github, model, sandbox, trace } = ctx;
  const { repo } = ctx.event;
  const started = Date.now();
  const isIgnored = makeIgnoreMatcher(config.ignorePaths);
  const files = (await trace.span("read_diff", () => github.listChangedFiles(repo, pr.number))).filter(
    (f) => !isIgnored(f.path),
  );
  if (files.length === 0) return null;
  const diff = describeDiff(files);
  const info = await github.getRepoInfo(repo);
  const token = await github.getToken();
  const workspace = await trace.span("create_workspace", () =>
    sandbox.createWorkspace({ cloneUrl: info.cloneUrl, token, ref: pr.baseRef, noCommands: true }),
  );
  try {
    await trace.span("checkout_pull_request", () => checkoutPullRequest(workspace, pr.number, token));
    const comments: ReviewComment[] = [];
    const run = await runStepAgent(ctx, {
      system: REVIEW_SYSTEM_PROMPT,
      task: reviewTaskPrompt({
        pr,
        diff: diff.text,
        request,
        extraInstructions: config.prompts.review,
      }),
      // Pull request code is never run, because anyone may have written it.
      tools: [...pickTools(ctx.tools, config.tools ?? [...READ_ONLY_TOOLS]), addCommentTool(diff.lines, comments)],
      toolContext: { workspace, isIgnored, allowedCommands: [], commandTimeoutMs: 0 },
    });

    const footer = formatFooter({
      model,
      usage: run.usage,
      costUsd: run.costUsd,
      durationMs: Date.now() - started,
      traceUrl: trace.url,
    });
    const body = [
      "### 🔎 IssueOrchestrator review",
      "",
      STOP_NOTES[run.stoppedBy],
      run.summary || "(no summary)",
      // `/fix` only works on our own pull requests.
      ...(comments.length && pr.sameRepo && pr.headRef.startsWith(BRANCH_PREFIX)
        ? ["", "Reply `/fix` to a comment to fix it, or comment `/fix all`."]
        : []),
      "",
      footer,
    ].join("\n");
    await trace.span("post_review", () =>
      github.createReview(repo, pr.number, { commitSha: pr.headSha, body, comments }),
    );
    return { run, comments };
  } finally {
    await workspace.dispose();
  }
}

/**
 * `/review` in a pull request's conversation, or a newly opened pull request when
 * `triggers.autoReview` is on: read the change and post a review with inline comments.
 */
export const reviewCommand: Command = {
  name: "review",

  matches(event: IssueOrchestratorEvent, config) {
    if (event.kind === "pull_request_opened") return config.triggers.autoReview;
    return event.kind === "issue_comment" && event.isPullRequest && parseReviewRequest(event.body) !== null;
  },

  async run(ctx) {
    const { event, github, trace } = ctx;
    const { repo, issueNumber: prNumber } = event;

    const pr = await trace.span("read_pull_request", () => github.getPullRequest(repo, prNumber));
    if (pr.state !== "open") {
      await github.createComment(repo, prNumber, "`/review` only works on open pull requests.");
      return;
    }
    if (event.kind === "issue_comment") {
      await github.acknowledge(repo, { id: event.commentId, isReviewComment: false }).catch(() => undefined);
    }

    const request = event.kind === "issue_comment" ? (parseReviewRequest(event.body) ?? "") : "";
    if (!(await reviewPullRequest(ctx, pr, request))) {
      await github.createComment(repo, prNumber, NOTHING_TO_REVIEW);
    }
  },
};
