import { parse as parseYaml, stringify as stringifyYaml } from "yaml";
import { z } from "zod";

/** Named instructions the agent loads only when a task needs them. */
export interface Skill {
  /** The skill's folder name. */
  name: string;
  /** When to use it. Always shown to the agent. */
  description: string;
  /** Markdown instructions. Shown when the agent loads the skill. */
  body: string;
}

/** The Agent Skills layout, which other coding agents read too. */
export const skillPath = (name: string) => `.github/skills/${name}/SKILL.md`;

/** The skill's name when `path` is a skill file. */
export const skillNameFromPath = (path: string) => /^\.github\/skills\/([\w.-]+)\/SKILL\.md$/.exec(path)?.[1];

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

/** Writes a skill file, keeping any other front matter fields of the file it replaces. */
export function formatSkill(skill: Skill, previous?: string): string {
  const old = previous && /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/.exec(previous)?.[1];
  const meta = { ...(old ? parseYaml(old) : {}), name: skill.name, description: skill.description };
  return `---\n${stringifyYaml(meta, { lineWidth: 0 })}---\n\n${skill.body.trim()}\n`;
}
