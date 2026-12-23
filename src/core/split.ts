import type { Comment } from "../github/client.js";
import type { CommandContext } from "../plugins/types.js";
import { SPEC_MARKER, SPLIT_MARKER } from "./comments.js";

export interface ProposedIssue {
  title: string;
  body: string;
}

export interface Split {
  commentId: number;
  issues: ProposedIssue[];
}

/** Starts each proposed issue in the comment, so issue bodies can't contain it. */
export const ISSUE_HEADING = /^### \d+\. (.+)$/m;

export const formatIssues = (issues: ProposedIssue[]): string =>
  issues.map(({ title, body }, i) => `### ${i + 1}. ${title}\n\n${body}`).join("\n\n");

/** Reads the issues back from the visible text, so a collaborator can edit the comment before approving it. */
function parseIssues(comment: string): ProposedIssue[] {
  const text = comment.replaceAll("\r\n", "\n");
  const end = text.lastIndexOf("\n---\n");
  const parts = text.slice(0, end < 0 ? undefined : end).split(ISSUE_HEADING);
  const issues: ProposedIssue[] = [];
  for (let i = 1; i < parts.length; i += 2) issues.push({ title: parts[i]!.trim(), body: parts[i + 1]!.trim() });
  return issues;
}

/** The latest proposal, if it is a split and not a spec. Only bot comments count, so nobody can plant a fake one. */
export function findSplit(comments: Comment[]): Split | null {
  const latest = comments
    .filter((c) => c.isBot && [SPEC_MARKER, SPLIT_MARKER].some((marker) => c.body.startsWith(marker)))
    .at(-1);
  if (!latest?.body.startsWith(SPLIT_MARKER)) return null;
  return { commentId: latest.id, issues: parseIssues(latest.body) };
}

/** Opens the proposed issues as sub-issues. Safe to repeat: each one carries a marker, so it is only created once. */
export async function createSubIssues({ event, config, github, trace }: CommandContext, split: Split): Promise<void> {
  const { repo, issueNumber } = event;
  const { commentId, issues } = split;
  if (issues.length === 0) {
    throw new Error("The proposed split has no issues with a `### 1. Title` heading. Comment `/split` for a new one.");
  }

  const existing = await trace.span("list_sub_issues", () => github.listSubIssues(repo, issueNumber));
  const numbers: number[] = [];
  let created = 0;
  try {
    for (const [i, { title, body }] of issues.entries()) {
      const marker = `<!-- issueorchestrator:split ${commentId}/${i + 1} -->`;
      let issue = existing.find((e) => e.body.includes(marker));
      if (!issue) {
        const text = [body, "", "---", `Part of #${issueNumber} (${i + 1} of ${issues.length}).`, marker].join("\n");
        issue = await trace.span("create_sub_issue", () =>
          github.createSubIssue(repo, issueNumber, { title, body: text }),
        );
        created++;
      }
      numbers.push(issue.number);
    }
  } catch (error) {
    throw new Error(
      `Only ${numbers.length} of ${issues.length} sub-issues exist now. Comment \`/approve\` again to create the rest. ${(error as Error).message}`,
      { cause: error },
    );
  }

  const { specLabel, buildLabel } = config.triggers;
  await github.createComment(
    repo,
    issueNumber,
    [
      created ? "Split into these sub-issues, in the order to do them:" : "This split already has its sub-issues:",
      "",
      ...numbers.map((n, i) => `${i + 1}. #${n}`),
      "",
      `Start with #${numbers[0]}: add the \`${specLabel}\` label there for a spec, or comment \`/approve\` to build it right away. Start each of the others once the ones before it are merged, so it builds on their code.`,
      ...(created
        ? []
        : ["", `To build this whole issue in one pull request instead, add the \`${buildLabel}\` label.`]),
    ].join("\n"),
  );
}
