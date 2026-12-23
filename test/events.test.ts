import { describe, expect, it } from "vitest";
import { toIssueOrchestratorEvent } from "../src/core/events.js";

const repository = { name: "demo", owner: { login: "acme" } };
const sender = { login: "dana", type: "User" };

describe("toIssueOrchestratorEvent", () => {
  it("maps an issue label event", () => {
    const event = toIssueOrchestratorEvent("issues", {
      action: "labeled",
      issue: { number: 7 },
      label: { name: "ai:spec" },
      repository,
      sender,
    });
    expect(event).toEqual({
      kind: "issue_labeled",
      repo: { owner: "acme", repo: "demo" },
      issueNumber: 7,
      label: "ai:spec",
      actor: { login: "dana", isBot: false },
    });
  });

  it("ignores labels on pull requests and other actions", () => {
    const base = { issue: { number: 7 }, label: { name: "x" }, repository, sender };
    expect(
      toIssueOrchestratorEvent("issues", { ...base, action: "labeled", issue: { number: 7, pull_request: {} } }),
    ).toBeNull();
    expect(toIssueOrchestratorEvent("issues", { ...base, action: "opened" })).toBeNull();
  });

  it("maps comments and flags bots", () => {
    const event = toIssueOrchestratorEvent("issue_comment", {
      action: "created",
      issue: { number: 3, pull_request: { url: "x" } },
      comment: { id: 99, body: "/approve", user: { login: "ci", type: "Bot" } },
      repository,
      sender,
    });
    expect(event).toMatchObject({
      kind: "issue_comment",
      isPullRequest: true,
      body: "/approve",
      actor: { isBot: true },
    });
  });

  it("returns null for unknown events and malformed payloads", () => {
    expect(toIssueOrchestratorEvent("push", {})).toBeNull();
    expect(toIssueOrchestratorEvent("issues", { action: "labeled" })).toBeNull();
  });
});

describe("pull requests", () => {
  const opened = (headRepo: string | null, type = "User", action = "opened") =>
    toIssueOrchestratorEvent("pull_request", {
      action,
      pull_request: {
        number: 8,
        head: { repo: headRepo && { full_name: headRepo } },
        base: { repo: { full_name: "acme/demo" } },
      },
      repository,
      sender: { login: "dana", type },
    });

  it("maps a new pull request", () => {
    expect(opened("acme/demo")).toEqual({
      kind: "pull_request_opened",
      repo: { owner: "acme", repo: "demo" },
      issueNumber: 8,
      actor: { login: "dana", isBot: false },
    });
  });

  it("ignores forks, deleted forks, bots and later pushes", () => {
    expect(opened("mallory/demo")).toBeNull();
    expect(opened(null)).toBeNull();
    expect(opened("acme/demo", "Bot")).toBeNull();
    expect(opened("acme/demo", "User", "synchronize")).toBeNull();
  });
});

describe("review comments", () => {
  it("maps an inline review comment on a pull request", () => {
    const event = toIssueOrchestratorEvent("pull_request_review_comment", {
      action: "created",
      pull_request: { number: 8 },
      comment: { id: 3, body: "/fix x", path: "a.ts", line: 4, diff_hunk: "@@", user: { login: "dana", type: "User" } },
      repository: { name: "demo", owner: { login: "acme" } },
      sender: { login: "dana", type: "User" },
    });
    expect(event).toEqual({
      kind: "review_comment",
      repo: { owner: "acme", repo: "demo" },
      issueNumber: 8,
      commentId: 3,
      body: "/fix x",
      path: "a.ts",
      line: 4,
      diffHunk: "@@",
      actor: { login: "dana", isBot: false },
    });
  });

  it("keeps the comment that a reply belongs to", () => {
    const event = toIssueOrchestratorEvent("pull_request_review_comment", {
      action: "created",
      pull_request: { number: 8 },
      comment: { id: 4, in_reply_to_id: 3, body: "/fix", path: "a.ts", user: { login: "dana", type: "User" } },
      repository: { name: "demo", owner: { login: "acme" } },
      sender: { login: "dana", type: "User" },
    });
    expect(event).toMatchObject({ commentId: 4, inReplyTo: 3 });
  });
});
