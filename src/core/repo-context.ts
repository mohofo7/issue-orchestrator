import picomatch from "picomatch";
import { ALWAYS_IGNORED } from "../config/repo-config.js";
import type { RepoRef } from "./events.js";
import type { GitHubClient, Issue } from "../github/client.js";

export interface RepoContext {
  /** Paths in the repo (filtered, capped). */
  tree: string[];
  files: { path: string; content: string }[];
}

const MAX_TREE_ENTRIES = 1500;
const MAX_FILES = 10;
const MAX_FILE_CHARS = 20_000;
const MAX_TOTAL_CHARS = 80_000;

/** Files that usually explain a project, read when present. */
const OVERVIEW_FILES = ["README.md", "CONTRIBUTING.md", "package.json", "pyproject.toml", "go.mod", "Cargo.toml"];

// Common words and path segments that match almost everything.
const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "this",
  "that",
  "from",
  "when",
  "should",
  "not",
  "are",
  "add",
  "src",
  "lib",
  "app",
  "index",
  "test",
  "tests",
  "dist",
]);

export function makeIgnoreMatcher(ignorePaths: string[]): (path: string) => boolean {
  return picomatch([...ALWAYS_IGNORED, ...ignorePaths], { dot: true });
}

function words(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((w) => w.length >= 3 && !STOPWORDS.has(w)),
  );
}

/**
 * Picks the files most likely to matter for an issue: overview files, paths
 * the issue mentions, then paths that share the most words with the issue.
 * Simple on purpose. The build agent can explore further with its tools.
 */
export function pickRelevantFiles(issue: Issue, paths: string[]): string[] {
  const text = `${issue.title}\n${issue.body}`;
  const issueWords = words(text);
  const mentioned = paths.filter((p) => text.includes(p));
  const overview = OVERVIEW_FILES.filter((f) => paths.includes(f));
  const scored = paths
    .map((p) => ({ p, score: [...words(p)].filter((w) => issueWords.has(w)).length }))
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score || a.p.length - b.p.length)
    .map((s) => s.p);
  return [...new Set([...mentioned, ...overview, ...scored])].slice(0, MAX_FILES);
}

export async function gatherRepoContext(
  github: GitHubClient,
  repo: RepoRef,
  issue: Issue,
  ignorePaths: string[],
): Promise<RepoContext> {
  const ref = (await github.getRepoInfo(repo)).defaultBranch;
  const isIgnored = makeIgnoreMatcher(ignorePaths);
  const paths = (await github.listFiles(repo, ref)).filter((p) => !isIgnored(p));

  const files: RepoContext["files"] = [];
  let total = 0;
  for (const path of pickRelevantFiles(issue, paths)) {
    const content = await github.getFile(repo, path, ref);
    if (content === null || content.includes("\u0000")) continue; // missing or binary
    const clipped = content.length > MAX_FILE_CHARS ? `${content.slice(0, MAX_FILE_CHARS)}\n…(truncated)` : content;
    if (total + clipped.length > MAX_TOTAL_CHARS) break;
    total += clipped.length;
    files.push({ path, content: clipped });
  }
  return { tree: paths.slice(0, MAX_TREE_ENTRIES), files };
}
