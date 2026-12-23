import { SPEC_HEADING, SPEC_MARKER } from "../core/comments.js";
import { NO_CHECKS_NOTE, runAgentSession, runnableCommands, STOP_NOTES } from "../core/agent-session.js";
import { openDraftPullRequest } from "../core/draft-pull-request.js";
import { createSubIssues, findSplit } from "../core/split.js";
import { buildSplit } from "../core/split-build.js";
import type { Comment } from "../github/client.js";
import type { Command } from "../plugins/types.js";
import { buildTaskPrompt } from "../prompts/build.js";

export const BRANCH_PREFIX = "issueorchestrator/";
export const branchFor = (issueNumber: number) => `${BRANCH_PREFIX}${issueNumber}`;

export const isApproveComment = (body: string) => body.trim().split(/\s+/)[0] === "/approve";

/** `all` must be alone on its line, so "/approve all good" doesn't start a long run. */
export const isApproveAll = (body: string) => /^\/approve\s+all\s*(\n|$)/i.test(body.trim());

/** The latest spec IssueOrchestrator posted. Only bot comments count, so nobody can plant a fake spec. */
export function findSpec(comments: Comment[]): string | null {
  const spec = comments.filter((c) => c.isBot && c.body.includes(SPEC_MARKER)).at(-1);
  if (!spec) return null;
  const text = spec.body.replace(SPEC_MARKER, "").replace(SPEC_HEADING, "");
  // The last rule starts our footer. The spec itself may contain others.
  const end = text.lastIndexOf("\n---\n");
  return (end === -1 ? text : text.slice(0, end)).trim();
}

/**
 * `/approve` comment or `ai:build` label on an issue: implement the spec in a
 * sandbox, push to issueorchestrator/<n>, and open a draft PR. When the latest
 * proposal is a split, `/approve` creates its sub-issues instead, and
 * `/approve all` builds every part, one after the other, into one draft PR.
 */
export const buildCommand: Command = {
  name: "build",

  matches(event, config) {
    if (event.kind === "issue_labeled") return event.label === config.triggers.buildLabel;
    return event.kind === "issue_comment" && !event.isPullRequest && isApproveComment(event.body);
  },

  async run(ctx) {
    const { event, config, github, trace } = ctx;
    const { repo, issueNumber } = event;
    const branch = branchFor(issueNumber);

    const [issue, comments, info] = await trace.span("read_issue", () =>
      Promise.all([
        github.getIssue(repo, issueNumber),
        github.listComments(repo, issueNumber),
        github.getRepoInfo(repo),
      ]),
    );
    const split = event.kind === "issue_comment" ? findSplit(comments) : null;
    if (split && event.kind === "issue_comment") {
      if (split.issues.length === 0) {
        throw new Error("The proposed split has no `### 1. Title` headings. Comment `/split` for a new one.");
      }
      return isApproveAll(event.body)
        ? buildSplit(ctx, { issue, split, branch, base: info.defaultBranch })
        : createSubIssues(ctx, split);
    }

    await github.createComment(repo, issueNumber, `🛠️ IssueOrchestrator is working on this. A draft PR will follow.`);

    const result = await runAgentSession(ctx, {
      cloneRef: info.defaultBranch,
      branch,
      newBranch: true,
      task: buildTaskPrompt({
        issue,
        spec: findSpec(comments),
        allowedCommands: runnableCommands(config),
        extraInstructions: config.prompts.build,
      }),
      commitTitle: `IssueOrchestrator: ${issue.title} (#${issueNumber})`,
    });
    const { run, footer } = result;

    if (result.changed.length === 0) {
      await github.createComment(
        repo,
        issueNumber,
        [
          `IssueOrchestrator finished without changing any files.`,
          STOP_NOTES[run.stoppedBy],
          "",
          run.summary,
          "",
          footer,
        ].join("\n"),
      );
      return;
    }

    const body = [
      `Closes #${issueNumber}`,
      "",
      STOP_NOTES[run.stoppedBy],
      "## Summary",
      run.summary || "(no summary)",
      "",
      "## Checks",
      result.checks.length ? result.checks.join("\n") : NO_CHECKS_NOTE,
      "",
      "## Files",
      "```\n" + result.diffStat + "\n```",
      "",
      "---",
      "Start a review comment with `/fix` to ask IssueOrchestrator to update this branch.",
      "",
      footer,
    ].join("\n");

    const pr = await openDraftPullRequest(
      ctx,
      { title: `IssueOrchestrator: ${issue.title}`, body, head: branch, base: info.defaultBranch },
      "open a PR from it, or delete the branch and comment `/approve` again",
    );
    await github.createComment(repo, issueNumber, `Opened draft PR #${pr.number}: ${pr.url}\n\n${footer}`);
    // GitHub starts no workflow for a PR opened with the workflow token, so announce it here, on behalf of who asked for the build.
    return { kind: "pull_request_opened", repo, issueNumber: pr.number, actor: event.actor };
  },
};
