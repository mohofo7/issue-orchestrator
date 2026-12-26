/**
 * Optional plugin, turned on with `plugins: langgraph`. It adds `/autofix`: review a pull
 * request, fix the findings, and review again until the review is clean.
 *
 * LangGraph only decides what runs next. The nodes call the same code as `/review` and `/fix`:
 *
 *   START ─▶ review ─▶ fix ─┐   either node can end the loop by setting `stop`
 *               ▲───────────┘
 */
import { setTimeout as sleep } from "node:timers/promises";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import type { AgentRun } from "../agent/loop.js";
import { canFix, fixPullRequest } from "../commands/fix.js";
import { NOTHING_TO_REVIEW, reviewPullRequest } from "../commands/review.js";
import { STOP_NOTES } from "../core/agent-session.js";
import { formatFooter } from "../core/comments.js";
import { sumUsage } from "../core/split-build.js";
import type { PullRequest, ReviewComment } from "../github/client.js";
import type { Command, CommandContext, IssueOrchestratorPlugin } from "./types.js";

const MAX_FIXES = 3;

/** What the nodes share. A node returns only the fields it changes. */
const State = Annotation.Root({
  /** The pull request as the last review saw it. */
  pr: Annotation<PullRequest>,
  findings: Annotation<ReviewComment[]>,
  fixes: Annotation<number>,
  /** Set when the loop must end, with the reason to show. */
  stop: Annotation<string | null>,
  /** Results of the allowed commands after the last fix. */
  checks: Annotation<string[]>,
  // These two have a reducer, so LangGraph adds what a node returns instead of replacing the list.
  runs: Annotation<AgentRun[]>({ reducer: (all, more) => all.concat(more), default: () => [] }),
  report: Annotation<string[]>({ reducer: (all, more) => all.concat(more), default: () => [] }),
});

const count = (n: number) => `${n} finding${n === 1 ? "" : "s"}`;

/** What is left of the limits for the whole loop. A run without a known price counts as free, like everywhere else. */
function budgetLeft({ config }: CommandContext, runs: AgentRun[]) {
  const { usage } = sumUsage(runs);
  return {
    maxCostUsd: config.maxCostUsd - runs.reduce((sum, run) => sum + (run.costUsd ?? 0), 0),
    maxTokensPerRun: config.maxTokensPerRun - usage.inputTokens - usage.outputTokens,
  };
}

function isSpent(ctx: CommandContext, runs: AgentRun[]): boolean {
  const left = budgetLeft(ctx, runs);
  return left.maxCostUsd <= 0 || left.maxTokensPerRun <= 0;
}

/** The step's own context, with its limits lowered to what the loop has left. */
function withinBudget(ctx: CommandContext, step: CommandContext, runs: AgentRun[]): CommandContext {
  const left = budgetLeft(ctx, runs);
  const { config } = step;
  return {
    ...step,
    config: {
      ...config,
      maxCostUsd: Math.min(config.maxCostUsd, left.maxCostUsd),
      maxTokensPerRun: Math.min(config.maxTokensPerRun, left.maxTokensPerRun),
    },
  };
}

/** GitHub takes a moment to show a push on the pull request, and until then its diff is the old one. */
async function pullRequestAfterPush({ event, github }: CommandContext, old: PullRequest): Promise<PullRequest> {
  for (let i = 0; i < 15; i++) {
    const pr = await github.getPullRequest(event.repo, old.number);
    if (pr.headSha !== old.headSha) return pr;
    await sleep(1000);
  }
  throw new Error(
    "The last fix is pushed, but GitHub doesn't show it on the pull request yet. Comment `/autofix` again.",
  );
}

function createGraph(ctx: CommandContext) {
  const reviewStep = ctx.forStep("review");
  const fixStep = ctx.forStep("fix");

  async function review(state: typeof State.State): Promise<typeof State.Update> {
    const pr = state.fixes === 0 ? state.pr : await pullRequestAfterPush(ctx, state.pr);
    if (!canFix(pr)) return { stop: "Stopped, because the pull request was closed." };
    const result = await reviewPullRequest(withinBudget(ctx, reviewStep, state.runs), pr, "");
    if (!result) return { stop: NOTHING_TO_REVIEW };

    const { run, comments: findings } = result;
    let stop: string | null = null;
    if (run.stoppedBy !== "done") {
      stop = "⚠️ Stopped, because the last review hit a limit. It may have missed problems.";
    } else if (findings.length === 0) {
      stop = "✅ The last review has no findings.";
    } else if (state.fixes === MAX_FIXES) {
      stop = `⚠️ Stopped after ${MAX_FIXES} rounds of fixes. The last review still has ${count(findings.length)}.`;
    } else if (isSpent(ctx, [...state.runs, run])) {
      stop = `⚠️ Stopped at the cost or token limit, with ${count(findings.length)} left to fix.`;
    }
    return { pr, findings, stop, runs: [run], report: [`**Review ${state.fixes + 1}:** ${count(findings.length)}`] };
  }

  async function fix(state: typeof State.State): Promise<typeof State.Update> {
    const { run, changed, checks } = await fixPullRequest(withinBudget(ctx, fixStep, state.runs), state.pr, {
      request: "",
      reviewComments: state.findings.map((finding) => ({ ...finding, diffHunk: "" })),
    });
    let stop: string | null = null;
    if (changed.length === 0) {
      stop = "⚠️ Stopped, because the last fix changed no files. Its notes below say why.";
    } else if (isSpent(ctx, [...state.runs, run])) {
      stop = "⚠️ Stopped at the cost or token limit. The last fix is pushed, but not reviewed.";
    }
    const fixes = state.fixes + 1;
    return {
      fixes,
      stop,
      runs: [run],
      report: [
        [`**Fix ${fixes}:** ${STOP_NOTES[run.stoppedBy]}`, run.summary.slice(0, 2000) || "(no summary)"].join("\n\n"),
      ],
      ...(changed.length ? { checks } : {}),
    };
  }

  // No checkpointer: every run starts from the pull request, so there is no state to keep between runs.
  return new StateGraph(State)
    .addNode("review", review)
    .addNode("fix", fix)
    .addEdge(START, "review")
    .addConditionalEdges("review", ({ stop }) => (stop ? END : "fix"), ["fix", END])
    .addConditionalEdges("fix", ({ stop }) => (stop ? END : "review"), ["review", END])
    .compile();
}

export const autofixCommand: Command = {
  name: "autofix",

  matches: (event) =>
    event.kind === "issue_comment" && event.isPullRequest && event.body.trim().split(/\s+/)[0] === "/autofix",

  async run(ctx) {
    const { event, github, trace } = ctx;
    if (event.kind !== "issue_comment") return;
    const { repo, issueNumber: prNumber } = event;
    const startedAt = Date.now();

    const pr = await trace.span("read_pull_request", () => github.getPullRequest(repo, prNumber));
    if (!canFix(pr)) {
      const answer = "`/autofix` only works on open pull requests that IssueOrchestrator opened.";
      await github.createComment(repo, prNumber, answer);
      return;
    }
    await github.acknowledge(repo, { id: event.commentId, isReviewComment: false }).catch(() => undefined);

    const { stop, report, checks, runs } = await createGraph(ctx).invoke({
      pr,
      findings: [],
      fixes: 0,
      stop: null,
      checks: [],
    });
    const models = new Set([ctx.forStep("review").model, ctx.forStep("fix").model]);
    const footer = formatFooter({
      model: [...models].join("`, `"),
      ...sumUsage(runs),
      durationMs: Date.now() - startedAt,
      traceUrl: trace.url,
    });
    await github.createComment(
      repo,
      prNumber,
      [
        "### 🔁 IssueOrchestrator autofix",
        "",
        stop,
        "",
        ...report.flatMap((entry) => [entry, ""]),
        ...(checks.length ? ["**Checks after the last fix**", "", ...checks, ""] : []),
        footer,
      ].join("\n"),
    );
  },
};

const plugin: IssueOrchestratorPlugin = {
  name: "langgraph",
  setup: (api) => api.addCommand(autofixCommand),
};

export default plugin;
