import { z } from "zod";
import { type AgentTool, ToolError } from "../agent/tools.js";
import { formatFooter, SPLIT_MARKER } from "../core/comments.js";
import { runReadOnlyAgent } from "../core/read-only-agent.js";
import { gatherRepoContext } from "../core/repo-context.js";
import { findSplit, formatIssues, ISSUE_HEADING, type ProposedIssue } from "../core/split.js";
import type { Command } from "../plugins/types.js";
import { buildSplitPrompt, SPLIT_SYSTEM_PROMPT } from "../prompts/split.js";
import { findSpec } from "./build.js";

/** The text after `/split`, or null when the comment doesn't start with `/split`. */
export function parseSplitRequest(body: string): string | null {
  const match = body.trim().match(/^\/split(?:\s+([\s\S]*))?$/);
  return match ? (match[1] ?? "").trim() : null;
}

/** Shows HTML comments as text, so they can't carry instructions past the person who approves the split. */
const showHidden = (text: string) => text.replaceAll("<!--", "&lt;!--");

// Ten issues of this size still fit in one GitHub comment.
const proposal = z.object({
  issues: z
    .array(
      z.object({
        title: z
          .string()
          .max(200)
          .regex(/^[^\r\n]*\S[^\r\n]*$/, "Use one line."),
        body: z.string().min(1).max(5000),
      }),
    )
    .min(2)
    .max(10),
});

function proposeSplitTool(save: (issues: ProposedIssue[]) => void): AgentTool<typeof proposal> {
  return {
    name: "propose_split",
    description: "Propose the full, ordered list of smaller issues. Calling it again replaces the list.",
    schema: proposal,
    async run({ issues }) {
      if (issues.some(({ body }) => ISSUE_HEADING.test(body))) {
        throw new ToolError('An issue body can\'t have headings like "### 1. Title". Use #### or bold text instead.');
      }
      save(issues.map(({ title, body }) => ({ title: showHidden(title.trim()), body: showHidden(body.trim()) })));
      return "Proposal saved.";
    },
  };
}

/** `/split` comment on an issue: propose smaller issues in a comment. `/approve` creates them, `/approve all` builds them. */
export const splitCommand: Command = {
  name: "split",

  matches(event) {
    return event.kind === "issue_comment" && !event.isPullRequest && parseSplitRequest(event.body) !== null;
  },

  async run(ctx) {
    const { event, config, github, model, trace } = ctx;
    if (event.kind !== "issue_comment") return;
    const { repo, issueNumber } = event;
    const started = Date.now();
    await github.acknowledge(repo, { id: event.commentId, isReviewComment: false }).catch(() => undefined);

    const [issue, comments] = await trace.span("read_issue", () =>
      Promise.all([github.getIssue(repo, issueNumber), github.listComments(repo, issueNumber)]),
    );
    const context = await trace.span("gather_context", () =>
      gatherRepoContext(github, repo, issue, config.ignorePaths),
    );

    let issues: ProposedIssue[] = [];
    const previous = findSplit(comments);
    const run = await runReadOnlyAgent(ctx, {
      system: SPLIT_SYSTEM_PROMPT,
      task: buildSplitPrompt({
        issue,
        context,
        spec: findSpec(comments),
        previousSplit: previous && formatIssues(previous.issues),
        request: parseSplitRequest(event.body) ?? "",
        extraInstructions: config.prompts.split,
      }),
      extraTools: [proposeSplitTool((proposed) => (issues = proposed))],
    });
    if (run.stoppedBy === "max_output") {
      throw new Error("The model hit `maxOutputTokens` before it finished the split. Raise it, or lower `effort`.");
    }
    if (run.stoppedBy !== "done") throw new Error(`${run.summary} There is no split yet.`);

    const footer = formatFooter({
      model,
      usage: run.usage,
      costUsd: run.costUsd,
      durationMs: Date.now() - started,
      traceUrl: trace.url,
    });
    // Without headings, so nothing in the summary reads as one more proposed issue.
    const summary = showHidden(run.summary.slice(0, 5000)).replace(/^#+ /gm, "");
    const body = issues.length
      ? [
          SPLIT_MARKER,
          `### ✂️ IssueOrchestrator split: ${issues.length} smaller issues`,
          "",
          summary,
          "",
          formatIssues(issues),
          "",
          "---",
          "To go ahead, comment one of these here:",
          "- `/approve all` to have every part done in order, in one draft PR. Each part can use the full cost limit of a build.",
          "- `/approve` to create these as sub-issues, and start each one yourself.",
          "",
          "You can edit this comment first, or comment `/split` with what to change.",
          "",
          footer,
        ]
      : ["### ✂️ IssueOrchestrator didn't split this issue", "", summary || "(no reason given)", "", footer];
    await trace.span("post_comment", () => github.createComment(repo, issueNumber, body.join("\n")));
  },
};
