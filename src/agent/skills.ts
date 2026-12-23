import { z } from "zod";
import { type Skill, skillPath } from "../config/skill-file.js";
import { type AgentTool, ToolError } from "./tools.js";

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
        return `${skill.body}\n\n(From ${skillPath(name)}. Paths in it are relative to that folder.)`;
      },
    },
  ];
}
