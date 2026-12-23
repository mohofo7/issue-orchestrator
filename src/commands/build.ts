import { SPEC_HEADING, SPEC_MARKER } from "../core/comments.js";
import { NO_CHECKS_NOTE, runAgentSession, runnableCommands, STOP_NOTES } from "../core/agent-session.js";
import { createSubIssues, findSplit } from "../core/split.js";
import type { Comment } from "../github/client.js";
import type { Command } from "../plugins/types.js";
import { buildTaskPrompt } from "../prompts/build.js";

export const BRANCH_PREFIX = "issueorchestrator/";
export const branchFor = (issueNumber: number) => `${BRANCH_PREFIX}${issueNumber}`;

export const isApproveComment = (body: string) => body.trim().split(/\s+/)[0] === "/approve";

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
 * proposal is a split, `/approve` creates its sub-issues instead.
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
    if (split) return createSubIssues(ctx, split);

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

    const pr =
      (await github.findPullRequest(repo, branch)) ??
      (await trace.span("open_pull_request", () =>
        github
          .createPullRequest(repo, {
            title: `IssueOrchestrator: ${issue.title}`,
            body,
            head: branch,
            base: info.defaultBranch,
            draft: true,
          })
          .catch((error: unknown) => {
            throw explainPullRequestError(error, branch);
          }),
      ));
    await github.createComment(repo, issueNumber, `Opened draft PR #${pr.number}: ${pr.url}\n\n${footer}`);
    // GitHub starts no workflow for a PR opened with the workflow token, so announce it here, on behalf of who asked for the build.
    return { kind: "pull_request_opened", repo, issueNumber: pr.number, actor: event.actor };
  },
};

/** GitHub Actions can't open PRs until the repo allows it; say how to fix that instead of only echoing the API error. */
export function explainPullRequestError(error: unknown, branch: string): unknown {
  if (!(error instanceof Error) || !/not permitted to create or approve pull requests/i.test(error.message))
    return error;
  return new Error(
    [
      "GitHub Actions isn't allowed to open pull requests in this repository.",
      'Turn on Settings → Actions → General → Workflow permissions → "Allow GitHub Actions to create and approve pull requests".',
      `The changes are already pushed to \`${branch}\`: open a PR from it, or delete the branch and comment \`/approve\` again.`,
    ].join(" "),
  );
}
