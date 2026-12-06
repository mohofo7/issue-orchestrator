import { runAgent, type AgentRun } from "../agent/loop.js";
import { formatExec, runAllowedCommand, type ToolContext } from "../agent/tools.js";
import { formatFooter, SPEC_MARKER } from "../core/comments.js";
import { checkoutNewBranch, commit, diffStat, push, remoteBranchExists, stageChanges } from "../core/git.js";
import { makeIgnoreMatcher } from "../core/repo-context.js";
import type { Comment } from "../github/client.js";
import type { Command } from "../plugins/types.js";
import { BUILD_SYSTEM_PROMPT, buildTaskPrompt } from "../prompts/build.js";

export const branchFor = (issueNumber: number) => `issuepilot/${issueNumber}`;

export const isApproveComment = (body: string) => body.trim().split(/\s+/)[0] === "/approve";

/** The latest spec IssuePilot posted. Only bot comments count, so nobody can plant a fake spec. */
export function findSpec(comments: Comment[]): string | null {
  const spec = comments.filter((c) => c.isBot && c.body.includes(SPEC_MARKER)).at(-1);
  if (!spec) return null;
  return spec.body.replace(SPEC_MARKER, "").split("\n---\n")[0]!.trim();
}

const STOP_NOTES: Record<AgentRun["stoppedBy"], string> = {
  done: "",
  max_iterations: "⚠️ The agent hit the iteration limit, so this change may be incomplete.",
  max_tokens: "⚠️ The agent hit the token limit, so this change may be incomplete.",
  max_cost: "⚠️ The agent hit the cost limit, so this change may be incomplete.",
};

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

  async run({ event, config, github, llm, model, sandbox, trace, tools }) {
    const started = Date.now();
    const { repo, issueNumber } = event;
    const branch = branchFor(issueNumber);

    const [issue, comments, info] = await trace.span("read_issue", () =>
      Promise.all([
        github.getIssue(repo, issueNumber),
        github.listComments(repo, issueNumber),
        github.getRepoInfo(repo),
      ]),
    );
    if (branch === info.defaultBranch) throw new Error("Refusing to work on the default branch.");
    await github.createComment(repo, issueNumber, `🛠️ IssuePilot is working on this. A draft PR will follow.`);

    const token = await github.getToken();
    const workspace = await trace.span("create_workspace", () =>
      sandbox.createWorkspace({ cloneUrl: info.cloneUrl, token, ref: info.defaultBranch }),
    );
    try {
      if (await remoteBranchExists(workspace, branch, token)) {
        throw new Error(
          `Branch \`${branch}\` already exists. Comment \`/fix\` on its PR to change it, or delete the branch to start over.`,
        );
      }
      await checkoutNewBranch(workspace, branch);
      const isIgnored = makeIgnoreMatcher(config.ignorePaths);
      const toolContext: ToolContext = {
        workspace,
        isIgnored,
        allowedCommands: config.allowedCommands,
        commandTimeoutMs: config.commandTimeoutSeconds * 1000,
      };

      const run = await runAgent({
        llm,
        model,
        system: BUILD_SYSTEM_PROMPT,
        task: buildTaskPrompt({
          issue,
          spec: findSpec(comments),
          allowedCommands: config.allowedCommands,
          extraInstructions: config.prompts.build,
        }),
        tools,
        toolContext,
        limits: {
          maxIterations: config.maxIterations,
          maxTokens: config.maxTokensPerRun,
          maxCostUsd: config.maxCostUsd,
        },
        trace,
      });

      const footer = formatFooter({
        model,
        usage: run.usage,
        costUsd: run.costUsd,
        durationMs: Date.now() - started,
        traceUrl: trace.url,
      });

      const changed = await trace.span("stage_changes", () => stageChanges(workspace, isIgnored));
      if (changed.length === 0) {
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

      const checks = await trace.span("run_checks", async () => {
        const out: string[] = [];
        for (const command of config.allowedCommands) {
          const result = await runAllowedCommand(toolContext, command);
          out.push(`${result.exitCode === 0 && !result.timedOut ? "✅" : "❌"} \`${command}\``);
          out.push("<details><summary>Output</summary>\n\n```\n" + formatExec(command, result) + "\n```\n</details>");
        }
        return out;
      });

      const stat = await diffStat(workspace);
      await trace.span("commit_and_push", async () => {
        await commit(workspace, `IssuePilot: ${issue.title} (#${issueNumber})\n\n${run.summary}`.slice(0, 4000));
        await push(workspace, branch, token);
      });

      const body = [
        `Closes #${issueNumber}`,
        "",
        STOP_NOTES[run.stoppedBy],
        "## Summary",
        run.summary || "(no summary)",
        "",
        "## Checks",
        checks.length
          ? checks.join("\n")
          : "No allowed commands are configured, so nothing was run. Add `allowedCommands` to `.github/issuepilot.yml`.",
        "",
        "## Files",
        "```\n" + stat + "\n```",
        "",
        "---",
        "Review comments that start with `/fix` will ask IssuePilot to update this branch.",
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
    } finally {
      await workspace.dispose();
    }
  },
};
