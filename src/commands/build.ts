import { SPEC_MARKER } from "../core/comments.js";
import { NO_CHECKS_NOTE, runAgentSession, STOP_NOTES } from "../core/agent-session.js";
import type { Comment } from "../github/client.js";
import type { Command } from "../plugins/types.js";
import { buildTaskPrompt } from "../prompts/build.js";

export const BRANCH_PREFIX = "issuepilot/";
export const branchFor = (issueNumber: number) => `${BRANCH_PREFIX}${issueNumber}`;

export const isApproveComment = (body: string) => body.trim().split(/\s+/)[0] === "/approve";

/** The latest spec IssuePilot posted. Only bot comments count, so nobody can plant a fake spec. */
export function findSpec(comments: Comment[]): string | null {
  const spec = comments.filter((c) => c.isBot && c.body.includes(SPEC_MARKER)).at(-1);
  if (!spec) return null;
  return spec.body.replace(SPEC_MARKER, "").split("\n---\n")[0]!.trim();
}

/**
 * `/approve` comment or `ai:build` label on an issue: implement the spec in a
 * sandbox, push to issuepilot/<n>, and open a draft PR.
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
    await github.createComment(repo, issueNumber, `🛠️ IssuePilot is working on this. A draft PR will follow.`);

    const result = await runAgentSession(ctx, {
      cloneRef: info.defaultBranch,
      branch,
      newBranch: true,
      task: buildTaskPrompt({
        issue,
        spec: findSpec(comments),
        allowedCommands: config.allowedCommands,
        extraInstructions: config.prompts.build,
      }),
      commitTitle: `IssuePilot: ${issue.title} (#${issueNumber})`,
    });
    const { run, footer } = result;

    if (result.changed.length === 0) {
      await github.createComment(
        repo,
        issueNumber,
        [
          `IssuePilot finished without changing any files.`,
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
      "Start a review comment with `/fix` to ask IssuePilot to update this branch.",
      "",
      footer,
    ].join("\n");

    const pr =
      (await github.findPullRequest(repo, branch)) ??
      (await trace.span("open_pull_request", () =>
        github.createPullRequest(repo, {
          title: `IssuePilot: ${issue.title}`,
          body,
          head: branch,
          base: info.defaultBranch,
          draft: true,
        }),
      ));
    await github.createComment(repo, issueNumber, `Opened draft PR #${pr.number}: ${pr.url}\n\n${footer}`);
  },
};
