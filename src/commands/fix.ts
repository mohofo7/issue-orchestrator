import {
  NO_CHECKS_NOTE,
  runAgentSession,
  runnableCommands,
  type SessionResult,
  STOP_NOTES,
} from "../core/agent-session.js";
import { FINDING_MARKER } from "../core/comments.js";
import type { IssueOrchestratorEvent } from "../core/events.js";
import type { PullRequest, ReviewThreadComment } from "../github/client.js";
import type { Command, CommandContext } from "../plugins/types.js";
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

/** Only open pull requests that IssueOrchestrator opened. */
export const canFix = (pr: PullRequest): boolean =>
  pr.headRef.startsWith(BRANCH_PREFIX) && pr.sameRepo && pr.state === "open";

/** Runs the fix agent on the pull request's branch and pushes its commit. */
export function fixPullRequest(
  ctx: CommandContext,
  pr: PullRequest,
  { reviewComments, ...input }: Pick<Parameters<typeof fixTaskPrompt>[0], "request" | "reviewComments" | "location">,
): Promise<SessionResult> {
  const { config } = ctx;
  return runAgentSession(ctx, {
    cloneRef: pr.headRef,
    branch: pr.headRef,
    newBranch: false,
    task: fixTaskPrompt({
      ...input,
      pr,
      reviewComments: reviewComments?.map((c) => ({ ...c, body: c.body.replace(FINDING_MARKER, "").trim() })),
      allowedCommands: runnableCommands(config),
      extraInstructions: config.prompts.fix ?? config.prompts.build,
    }),
    commitTitle: `IssueOrchestrator: address review on #${pr.number}`,
  });
}

/**
 * A review comment (inline or in the PR conversation) starting with `/fix` on
 * one of IssueOrchestrator's own PRs: update its branch and reply. As a reply to a
 * review comment, it fixes that comment. `/fix all` fixes every open review finding.
 */
export const fixCommand: Command = {
  name: "fix",

  matches: (event) => isFixEvent(event),

  async run(ctx) {
    const { event, github, trace } = ctx;
    if (!isFixEvent(event)) return;
    const { repo, issueNumber: prNumber } = event;
    const isReviewComment = event.kind === "review_comment";
    const reply = (body: string) =>
      isReviewComment
        ? github.replyToReviewComment(repo, prNumber, event.inReplyTo ?? event.commentId, body)
        : github.createComment(repo, prNumber, body).then(() => undefined);

    const pr = await trace.span("read_pull_request", () => github.getPullRequest(repo, prNumber));
    if (!canFix(pr)) {
      await reply("`/fix` only works on open pull requests that IssueOrchestrator opened.");
      return;
    }
    await github.acknowledge(repo, { id: event.commentId, isReviewComment }).catch(() => undefined);

    const request = parseFixRequest(event.body) ?? "";
    const fixAll = request.toLowerCase() === "all";
    let reviewComments: ReviewThreadComment[] = [];
    if (fixAll) {
      // Only our own findings: anyone can comment on a public pull request, and nobody read these one by one.
      reviewComments = (await trace.span("read_findings", () => github.listOpenReviewComments(repo, prNumber))).filter(
        (c) => c.isBot && c.body.includes(FINDING_MARKER),
      );
      if (reviewComments.length === 0) {
        await reply("There are no open review findings to fix. Comment `/review` to get a review.");
        return;
      }
    } else if (isReviewComment && event.inReplyTo) {
      const { inReplyTo } = event;
      reviewComments = [await trace.span("read_review_comment", () => github.getReviewComment(repo, inReplyTo))];
    }

    const result = await fixPullRequest(ctx, pr, {
      request: fixAll ? "" : request,
      reviewComments,
      location:
        isReviewComment && !reviewComments.length
          ? { path: event.path, line: event.line, diffHunk: event.diffHunk }
          : undefined,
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
