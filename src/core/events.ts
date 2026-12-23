import { z } from "zod";

/**
 * IssueOrchestrator's own event shape. Both entry points (webhook server and GitHub
 * Action) turn GitHub payloads into these, so the core never sees raw payloads.
 */
export interface RepoRef {
  owner: string;
  repo: string;
}

export interface Actor {
  login: string;
  isBot: boolean;
}

export type IssueOrchestratorEvent =
  | {
      kind: "issue_labeled";
      repo: RepoRef;
      issueNumber: number;
      label: string;
      actor: Actor;
    }
  | {
      kind: "issue_comment";
      repo: RepoRef;
      issueNumber: number;
      isPullRequest: boolean;
      commentId: number;
      body: string;
      actor: Actor;
    }
  | {
      /** An inline review comment on a pull request's diff. */
      kind: "review_comment";
      repo: RepoRef;
      /** The pull request number. PRs are issues too, so error comments go to the PR. */
      issueNumber: number;
      commentId: number;
      /** The first comment of the thread, when this one is a reply. */
      inReplyTo?: number;
      body: string;
      path: string;
      line: number | null;
      diffHunk: string;
      actor: Actor;
    }
  | {
      /** A new pull request from a branch in the same repo. */
      kind: "pull_request_opened";
      repo: RepoRef;
      /** The pull request number. */
      issueNumber: number;
      actor: Actor;
    };

const user = z.object({ login: z.string(), type: z.string() });
const repository = z.object({ name: z.string(), owner: z.object({ login: z.string() }) });

const labeledPayload = z.object({
  action: z.literal("labeled"),
  issue: z.object({ number: z.number(), pull_request: z.unknown().optional() }),
  label: z.object({ name: z.string() }),
  repository,
  sender: user,
});

const commentPayload = z.object({
  action: z.literal("created"),
  issue: z.object({ number: z.number(), pull_request: z.unknown().optional() }),
  comment: z.object({ id: z.number(), body: z.string(), user }),
  repository,
  sender: user,
});

const reviewCommentPayload = z.object({
  action: z.literal("created"),
  pull_request: z.object({ number: z.number() }),
  comment: z.object({
    id: z.number(),
    in_reply_to_id: z.number().optional(),
    body: z.string(),
    path: z.string(),
    line: z.number().nullable().optional(),
    diff_hunk: z.string().optional(),
    user,
  }),
  repository,
  sender: user,
});

const branchRepo = z.object({ repo: z.object({ full_name: z.string() }).nullable() });

const pullRequestPayload = z.object({
  action: z.literal("opened"),
  pull_request: z.object({ number: z.number(), head: branchRepo, base: branchRepo }),
  repository,
  sender: user,
});

const actor = (u: z.infer<typeof user>): Actor => ({ login: u.login, isBot: u.type === "Bot" });
const repoRef = (r: z.infer<typeof repository>): RepoRef => ({ owner: r.owner.login, repo: r.name });

/** Returns null for events IssueOrchestrator doesn't handle. */
export function toIssueOrchestratorEvent(eventName: string, payload: unknown): IssueOrchestratorEvent | null {
  if (eventName === "issues") {
    const p = labeledPayload.safeParse(payload);
    if (!p.success || p.data.issue.pull_request) return null;
    return {
      kind: "issue_labeled",
      repo: repoRef(p.data.repository),
      issueNumber: p.data.issue.number,
      label: p.data.label.name,
      actor: actor(p.data.sender),
    };
  }
  if (eventName === "issue_comment") {
    const p = commentPayload.safeParse(payload);
    if (!p.success) return null;
    return {
      kind: "issue_comment",
      repo: repoRef(p.data.repository),
      issueNumber: p.data.issue.number,
      isPullRequest: Boolean(p.data.issue.pull_request),
      commentId: p.data.comment.id,
      body: p.data.comment.body,
      actor: actor(p.data.comment.user),
    };
  }
  if (eventName === "pull_request_review_comment") {
    const p = reviewCommentPayload.safeParse(payload);
    if (!p.success) return null;
    return {
      kind: "review_comment",
      repo: repoRef(p.data.repository),
      issueNumber: p.data.pull_request.number,
      commentId: p.data.comment.id,
      inReplyTo: p.data.comment.in_reply_to_id,
      body: p.data.comment.body,
      path: p.data.comment.path,
      line: p.data.comment.line ?? null,
      diffHunk: p.data.comment.diff_hunk ?? "",
      actor: actor(p.data.comment.user),
    };
  }
  if (eventName === "pull_request") {
    const p = pullRequestPayload.safeParse(payload);
    if (!p.success) return null;
    const { number, head, base } = p.data.pull_request;
    // Anyone can open a pull request from a fork, and bots can open many. Neither may start a paid run.
    if (head.repo?.full_name !== base.repo?.full_name || p.data.sender.type === "Bot") return null;
    return {
      kind: "pull_request_opened",
      repo: repoRef(p.data.repository),
      issueNumber: number,
      actor: actor(p.data.sender),
    };
  }
  return null;
}
