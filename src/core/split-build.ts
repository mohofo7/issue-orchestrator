import type { AgentRun } from "../agent/loop.js";
import type { Issue } from "../github/client.js";
import type { CommandContext, TokenUsage } from "../plugins/types.js";
import { buildTaskPrompt } from "../prompts/build.js";
import { NO_CHECKS_NOTE, runAgentSession, runnableCommands, type SessionResult, STOP_NOTES } from "./agent-session.js";
import { formatFooter } from "./comments.js";
import { openDraftPullRequest } from "./draft-pull-request.js";
import type { IssueOrchestratorEvent } from "./events.js";
import { type Split, subIssueMarker } from "./split.js";

/** Ends the commit message of each part, so another `/approve all` can continue where the last one stopped. */
const TRAILER = "IssueOrchestrator-Part:";

/** What earlier runs of this split pushed: whether they pushed anything, and the parts they finished. */
function readProgress(commitMessages: string[], commentId: number): { started: boolean; done: Set<number> } {
  const parts = commitMessages
    .map((message) => message.trimEnd().split("\n").at(-1)!)
    .map((line) => line.match(new RegExp(`^${TRAILER} ${commentId}/(\\d+)( \\(incomplete\\))?$`)))
    .filter((match) => match !== null);
  return { started: parts.length > 0, done: new Set(parts.filter((m) => !m[2]).map((m) => Number(m[1]))) };
}

/** What several agent runs used together. The cost is undefined when one of them has no known price. */
export function sumUsage(runs: AgentRun[]): { usage: TokenUsage; costUsd?: number } {
  const usage: TokenUsage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0 };
  let costUsd: number | undefined = 0;
  for (const run of runs) {
    usage.inputTokens += run.usage.inputTokens;
    usage.outputTokens += run.usage.outputTokens;
    usage.cacheReadTokens! += run.usage.cacheReadTokens ?? 0;
    costUsd = costUsd === undefined || run.costUsd === undefined ? undefined : costUsd + run.costUsd;
  }
  return { usage, costUsd };
}

/**
 * `/approve all`: builds every part of a split on one branch, each with its own agent run and
 * commit, and opens one draft PR. Stops at the first part that isn't finished, because the next
 * ones need it.
 */
export async function buildSplit(
  ctx: CommandContext,
  { issue, split, branch, base }: { issue: Issue; split: Split; branch: string; base: string },
): Promise<IssueOrchestratorEvent | void> {
  const { event, config, github, model, trace } = ctx;
  const { repo, issueNumber } = event;
  const { commentId, issues } = split;
  const startedAt = Date.now();

  const [subIssues, commitMessages] = await trace.span("read_progress", () =>
    Promise.all([github.listSubIssues(repo, issueNumber), github.listCommitMessages(repo, branch)]),
  );
  const progress = readProgress(commitMessages ?? [], commentId);
  if (commitMessages && !progress.started) {
    throw new Error(
      `Branch \`${branch}\` already exists, with other work on it. Delete the branch to build this split, or comment \`/fix\` on its PR to change it.`,
    );
  }
  const parts = issues.map((part, i) => {
    const number = i + 1;
    // They exist when someone commented `/approve` before `/approve all`.
    const subIssue = subIssues.find((s) => s.body.includes(subIssueMarker(commentId, number)));
    return { ...part, number, subIssue, pushed: progress.done.has(number) };
  });
  const todo = parts.filter((p) => !p.pushed && !p.subIssue?.closed);

  if (todo.length === 0) {
    const open = await github.findPullRequest(repo, branch);
    if (open || !progress.started) {
      const answer = open
        ? `Every part of this split is already in PR #${open.number}: ${open.url}`
        : "There is nothing left to do: the sub-issues of this split are all closed.";
      await github.createComment(repo, issueNumber, answer);
      return;
    }
  } else {
    const what =
      todo.length === parts.length
        ? `all ${parts.length} parts of the split, in order`
        : `the rest of the split, from part ${todo[0]!.number} of ${parts.length}`;
    await github.createComment(
      repo,
      issueNumber,
      `🛠️ IssueOrchestrator is working on ${what}. Each part is pushed to \`${branch}\` when it is done, and one draft PR follows at the end.`,
    );
  }

  const results = new Map<number, SessionResult>();
  let branchExists = progress.started;
  for (const { number, title, body } of todo) {
    const name = `part ${number} of ${parts.length} ("${title}")`;
    const retry = "Comment `/approve all` again to continue from this part. Finished parts are kept.";
    const result = await runAgentSession(ctx, {
      cloneRef: branchExists ? branch : base,
      branch,
      newBranch: !branchExists,
      task: buildTaskPrompt({
        issue: { ...issue, title, body },
        spec: null,
        part: { number, titles: parts.map((p) => p.title) },
        allowedCommands: runnableCommands(config),
        extraInstructions: config.prompts.build,
      }),
      commitTitle: `IssueOrchestrator: ${title} (#${issueNumber}, part ${number} of ${parts.length})`,
      commitTrailer: ({ stoppedBy }) =>
        `${TRAILER} ${commentId}/${number}${stoppedBy === "done" ? "" : " (incomplete)"}`,
    }).catch((error: unknown) => {
      throw new Error(`Failed at ${name}. ${retry}\n${(error as Error).message}`, { cause: error });
    });
    if (result.run.stoppedBy !== "done") {
      throw new Error(`Stopped at ${name}. ${retry}\n${STOP_NOTES[result.run.stoppedBy]}`);
    }
    if (result.changed.length > 0) branchExists = true;
    results.set(number, result);
  }

  const footer = formatFooter({
    model,
    ...sumUsage([...results.values()].map((r) => r.run)),
    durationMs: Date.now() - startedAt,
    traceUrl: trace.url,
  });
  if (!branchExists) {
    await github.createComment(
      repo,
      issueNumber,
      `IssueOrchestrator finished without changing any files.\n\n${footer}`,
    );
    return;
  }

  const describe = ({ number, title, pushed, subIssue }: (typeof parts)[number]): string[] => {
    const result = results.get(number);
    const text = result
      ? // Ten summaries must fit in one PR description, so the full check output comes only once, below.
        [
          result.changed.length ? "" : "No files changed.",
          result.run.summary.slice(0, 2000) || "(no summary)",
          "",
          ...result.checks.filter((line) => !line.startsWith("<details>")),
        ]
      : [pushed ? "Done in an earlier run. Its commit has the summary." : `Already done in #${subIssue!.number}.`];
    return [`### ${number}. ${title}`, "", ...text, ""];
  };
  const checks = [...results.values()].findLast((r) => r.checks.length)?.checks;
  const closes = [issueNumber, ...parts.filter((p) => p.subIssue && !p.subIssue.closed).map((p) => p.subIssue!.number)];
  const prBody = [
    ...closes.map((n) => `Closes #${n}`),
    "",
    "## Parts",
    "Each part has its own commit, so you can review them one by one.",
    "",
    ...parts.flatMap(describe),
    "## Checks after the last change",
    checks?.join("\n") ?? (config.allowedCommands.length ? "Nothing ran in this run." : NO_CHECKS_NOTE),
    "",
    "---",
    "Start a review comment with `/fix` to ask IssueOrchestrator to update this branch.",
    "",
    footer,
  ].join("\n");
  const pr = await openDraftPullRequest(
    ctx,
    { title: `IssueOrchestrator: ${issue.title}`, body: prBody, head: branch, base },
    "comment `/approve all` again to open the PR",
  );
  await github.createComment(repo, issueNumber, `Every part is in draft PR #${pr.number}: ${pr.url}\n\n${footer}`);
  return { kind: "pull_request_opened", repo, issueNumber: pr.number, actor: event.actor };
}
