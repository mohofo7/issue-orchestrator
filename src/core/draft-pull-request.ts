import type { PullRequestRef } from "../github/client.js";
import type { CommandContext } from "../plugins/types.js";

/** The open pull request from `head`, or a new draft one. */
export async function openDraftPullRequest(
  { event, github, trace }: CommandContext,
  pr: { title: string; body: string; head: string; base: string },
  /** What to do once GitHub Actions may open pull requests. */
  retry: string,
): Promise<PullRequestRef> {
  return (
    (await github.findPullRequest(event.repo, pr.head)) ??
    (await trace.span("open_pull_request", () =>
      github.createPullRequest(event.repo, { ...pr, draft: true }).catch((error: unknown) => {
        throw explainPullRequestError(error, pr.head, retry);
      }),
    ))
  );
}

/** GitHub Actions can't open PRs until the repo allows it; say how to fix that instead of only echoing the API error. */
function explainPullRequestError(error: unknown, branch: string, retry: string): unknown {
  if (!(error instanceof Error) || !/not permitted to create or approve pull requests/i.test(error.message))
    return error;
  return new Error(
    [
      "GitHub Actions isn't allowed to open pull requests in this repository.",
      'Turn on Settings → Actions → General → Workflow permissions → "Allow GitHub Actions to create and approve pull requests".',
      `The changes are already pushed to \`${branch}\`: ${retry}.`,
    ].join(" "),
  );
}
