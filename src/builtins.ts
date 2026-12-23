import { builtinTools } from "./agent/tools.js";
import { buildCommand } from "./commands/build.js";
import { fixCommand } from "./commands/fix.js";
import { reviewCommand } from "./commands/review.js";
import { specCommand } from "./commands/spec.js";
import { splitCommand } from "./commands/split.js";
import { createAnthropicProvider } from "./llm/anthropic.js";
import { createOpenAiProvider } from "./llm/openai.js";
import type { IssueOrchestratorPlugin } from "./plugins/types.js";
import { createDockerSandbox } from "./sandbox/docker.js";
import { localSandbox } from "./sandbox/local.js";
import { createLangfuseTracer, langfuseOptionsFromEnv } from "./tracing/langfuse.js";
import { noopTracer } from "./tracing/noop.js";

/** Everything IssueOrchestrator ships with is registered the same way a plugin would be. */
export const builtinPlugin: IssueOrchestratorPlugin = {
  name: "issueorchestrator-builtins",
  setup(api) {
    api.addProvider("anthropic", createAnthropicProvider);
    api.addProvider("openai", createOpenAiProvider);
    api.addTracer("none", () => noopTracer);
    api.addTracer("langfuse", () => createLangfuseTracer(langfuseOptionsFromEnv()));
    api.addSandbox("local", () => localSandbox);
    api.addSandbox("docker", createDockerSandbox);
    api.addCommand(specCommand);
    api.addCommand(splitCommand);
    api.addCommand(buildCommand);
    api.addCommand(fixCommand);
    api.addCommand(reviewCommand);
    for (const tool of builtinTools) api.addTool(tool);
  },
};
