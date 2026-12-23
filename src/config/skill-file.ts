import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { SETTINGS_DIR } from "./repo-config.js";

/** Named instructions the agent loads only when a task needs them. */
export interface Skill {
  /** The skill's folder name. */
  name: string;
  /** When to use it. Always shown to the agent. */
  description: string;
  /** Markdown instructions. Shown when the agent loads the skill. */
  body: string;
}

/** The Agent Skills layout. */
export const skillPath = (name: string) => `${SETTINGS_DIR}/skills/${name}/SKILL.md`;

/** The skill's name when `path` is a skill file. */
export const skillNameFromPath = (path: string) => /^\.orchestrator\/skills\/([\w.-]+)\/SKILL\.md$/.exec(path)?.[1];

// Not strict: skills written for other agents may carry more fields.
const frontMatter = z.object({ description: z.string().trim().min(1) });

export function parseSkill(name: string, text: string): Skill {
  const match = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text);
  const meta = match && frontMatter.safeParse(parseYaml(match[1]!));
  if (!meta?.success) {
    throw new Error(`${skillPath(name)} must start with front matter that has a description.`);
  }
  return { name, description: meta.data.description, body: match![2]!.trim() };
}
