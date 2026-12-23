import { parseSkill, type Skill, skillNameFromPath, skillPath } from "../config/skill-file.js";
import type { GitHubClient } from "../github/client.js";
import type { RepoRef } from "./events.js";

/**
 * Reads the repo's skills from `ref`, or only those in `names`. Pass the default
 * branch, so a pull request can't add its own.
 */
export async function loadSkills(github: GitHubClient, repo: RepoRef, ref: string, names?: string[]): Promise<Skill[]> {
  const found = (await github.listFiles(repo, ref)).filter((path) => skillNameFromPath(path));
  const missing = names?.filter((name) => !found.includes(skillPath(name)));
  if (missing?.length) throw new Error(`The config lists skills that don't exist: ${missing.join(", ")}.`);
  const paths = names ? found.filter((path) => names.includes(skillNameFromPath(path)!)) : found;
  return Promise.all(
    paths.map(async (path) => parseSkill(skillNameFromPath(path)!, (await github.getFile(repo, path, ref)) ?? "")),
  );
}
