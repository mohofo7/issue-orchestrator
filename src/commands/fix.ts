import { NO_CHECKS_NOTE, runAgentSession, runnableCommands, STOP_NOTES } from "../core/agent-session.js";
import type { IssueOrchestratorEvent } from "../core/events.js";
import type { Command } from "../plugins/types.js";
import { fixTaskPrompt } from "../prompts/build.js";
import { BRANCH_PREFIX } from "./build.js";

/** The text after `/fix`, or null when the comment doesn't start with `/fix`. */
export function parseFixRequest(body: string): string | null {
  const match = body.trim().match(/^\/fix(?:\s+([\s\S]*))?$/);
  return match ? (match[1] ?? "").trim() : null;
}

function isFixEvent(
  event: IssueOrchestratorEvent,
): event is Extract<IssueOrchestratorEvent, { kind: "review_comment" | "issue_comment" }> {
  if (event.kind === "review_comment") return parseFixRequest(event.body) !== null;
  return event.kind === "issue_comment" && event.isPullRequest && parseFixRequest(event.body) !== null;
}

/**
 * A review comment (inline or in the PR conversation) starting with `/fix` on
 * one of IssueOrchestrator's own PRs: update its branch and reply.
 */
export const fixCommand: Command = {
  name: "fix",

  matches: (event) => isFixEvent(event),

  async run(ctx) {
    const { event, config, github, trace } = ctx;
    if (!isFixEvent(event)) return;
    const { repo, issueNumber: prNumber } = event;
    const isReviewComment = event.kind === "review_comment";
    const reply = (body: string) =>
      isReviewComment
        ? github.replyToReviewComment(repo, prNumber, event.commentId, body)
        : github.createComment(repo, prNumber, body).then(() => undefined);

    const pr = await trace.span("read_pull_request", () => github.getPullRequest(repo, prNumber));
    if (!pr.headRef.startsWith(BRANCH_PREFIX) || !pr.sameRepo || pr.state !== "open") {
      await reply("`/fix` only works on open pull requests that IssueOrchestrator opened.");
      return;
    }
    await github.acknowledge(repo, { id: event.commentId, isReviewComment }).catch(() => undefined);

    const result = await runAgentSession(ctx, {
      cloneRef: pr.headRef,
      branch: pr.headRef,
      newBranch: false,
      task: fixTaskPrompt({
        pr,
        request: parseFixRequest(event.body) ?? "",
        location: isReviewComment ? { path: event.path, line: event.line, diffHunk: event.diffHunk } : undefined,
        allowedCommands: runnableCommands(config),
        extraInstructions: config.prompts.fix ?? config.prompts.build,
      }),
      commitTitle: `IssueOrchestrator: address review on #${prNumber}`,
    });
    const { run, footer } = result;

    if (result.changed.length === 0) {
      await reply(["I didn't change any files.", STOP_NOTES[run.stoppedBy], "", run.summary, "", footer].join("\n"));
      return;
    }
    await reply(
      [
        `Pushed an update to \`${pr.headRef}\`.`,
        STOP_NOTES[run.stoppedBy],
        "",
        run.summary || "(no summary)",
        "",
        result.checks.length ? result.checks.join("\n") : NO_CHECKS_NOTE,
        "",
        footer,
      ].join("\n"),
    );
  },
};
