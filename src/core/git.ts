import { gitAuthArgs } from "../sandbox/local.js";
import type { Workspace } from "../plugins/types.js";

const GIT_TIMEOUT_MS = 120_000;
const AUTHOR = ["-c", "user.name=IssueOrchestrator", "-c", "user.email=issueorchestrator@users.noreply.github.com"];

async function git(ws: Workspace, args: string[], secret?: string): Promise<string> {
  const result = await ws.exec(["git", ...args], { timeoutMs: GIT_TIMEOUT_MS });
  if (result.exitCode !== 0) {
    const stderr = secret ? result.stderr.replaceAll(secret, "***") : result.stderr;
    const shown = args.filter((a) => !a.startsWith("http.extraHeader")).join(" ");
    throw new Error(`git ${shown} failed: ${stderr.trim().slice(0, 500)}`);
  }
  return result.stdout;
}

export const checkoutNewBranch = (ws: Workspace, branch: string) => git(ws, ["checkout", "-B", branch]);

/** Checks out a pull request's code. GitHub serves this ref from the base repo, also when the branch lives in a fork. */
export async function checkoutPullRequest(ws: Workspace, prNumber: number, token: string): Promise<void> {
  await git(ws, [...gitAuthArgs(token), "fetch", "--depth", "1", "origin", `refs/pull/${prNumber}/head`], token);
  await git(ws, ["checkout", "-q", "--detach", "FETCH_HEAD"]);
}

/**
 * Stages every change except files matching `isIgnored` (secrets such as .env
 * that a command may have created) and returns the staged paths.
 */
export async function stageChanges(ws: Workspace, isIgnored: (path: string) => boolean): Promise<string[]> {
  await git(ws, ["add", "-A"]);
  const staged = (await git(ws, ["diff", "--cached", "--name-only", "-z"])).split("\0").filter(Boolean);
  const blocked = staged.filter(isIgnored);
  if (blocked.length) await git(ws, ["reset", "-q", "--", ...blocked]);
  return staged.filter((p) => !isIgnored(p));
}

export async function commit(ws: Workspace, message: string): Promise<void> {
  await git(ws, [...AUTHOR, "commit", "-q", "-m", message]);
}

/** Plain push, never forced, so commits someone else added to the branch are never lost. */
export async function push(ws: Workspace, branch: string, token: string): Promise<void> {
  await git(ws, [...gitAuthArgs(token), "push", "origin", `HEAD:refs/heads/${branch}`], token);
}

export async function remoteBranchExists(ws: Workspace, branch: string, token: string): Promise<boolean> {
  const out = await git(ws, [...gitAuthArgs(token), "ls-remote", "--heads", "origin", branch], token);
  return out.trim() !== "";
}

export async function diffStat(ws: Workspace): Promise<string> {
  return (await git(ws, ["diff", "--cached", "--stat"])).trim();
}
