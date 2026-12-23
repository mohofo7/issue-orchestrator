import { parseSkill, type Skill, skillNameFromPath } from "../config/skill-file.js";
import type { GitHubClient } from "../github/client.js";
import type { RepoRef } from "./events.js";

/** Reads the repo's skills from `ref`. Pass the default branch, so a pull request can't add its own. */
export async function loadSkills(github: GitHubClient, repo: RepoRef, ref: string): Promise<Skill[]> {
  const paths = (await github.listFiles(repo, ref)).filter((path) => skillNameFromPath(path));
  return Promise.all(
    paths.map(async (path) => parseSkill(skillNameFromPath(path)!, (await github.getFile(repo, path, ref)) ?? "")),
  );
}
