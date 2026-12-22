import { z } from "zod";
import { type AgentTool, ToolError } from "./tools.js";

/** Named instructions the agent loads only when a task needs them. */
export interface Skill {
  name: string;
  /** When to use it. Always shown to the agent. */
  description: string;
  /** Markdown instructions. Shown when the agent loads the skill. */
  body: string;
}

/** One tool that lists the skills in its description and returns a skill's instructions. No skills, no tool. */
export function skillTools(skills: Skill[]): AgentTool<z.ZodObject<{ name: z.ZodString }>>[] {
  if (skills.length === 0) return [];
  return [
    {
      name: "load_skill",
      description:
        "Load instructions from the maintainers for a kind of work. Load each skill that fits the task before you edit files, and follow it. Skills:\n" +
        skills.map((s) => `- ${s.name}: ${s.description}`).join("\n"),
      schema: z.object({ name: z.string().min(1) }),
      async run({ name }) {
        const skill = skills.find((s) => s.name === name);
        if (!skill)
          throw new ToolError(`No skill named "${name}". Available: ${skills.map((s) => s.name).join(", ")}.`);
        return skill.body;
      },
    },
  ];
}
