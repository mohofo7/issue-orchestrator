import { builtinTools } from "./agent/tools.js";
import { buildCommand } from "./commands/build.js";
import { fixCommand } from "./commands/fix.js";
import { specCommand } from "./commands/spec.js";
import { createAnthropicProvider } from "./llm/anthropic.js";
import { createOpenAiProvider } from "./llm/openai.js";
import type { IssuePilotPlugin } from "./plugins/types.js";
import { localSandbox } from "./sandbox/local.js";
import { createLangfuseTracer, langfuseOptionsFromEnv } from "./tracing/langfuse.js";
import { noopTracer } from "./tracing/noop.js";

/** Everything IssuePilot ships with is registered the same way a plugin would be. */
export const builtinPlugin: IssuePilotPlugin = {
  name: "issuepilot-builtins",
  setup(api) {
    api.addProvider("anthropic", createAnthropicProvider);
    api.addProvider("openai", createOpenAiProvider);
    api.addTracer("none", () => noopTracer);
    api.addTracer("langfuse", () => createLangfuseTracer(langfuseOptionsFromEnv()));
    api.addSandbox("local", () => localSandbox);
    api.addCommand(specCommand);
    api.addCommand(buildCommand);
    api.addCommand(fixCommand);
    for (const tool of builtinTools) api.addTool(tool);
  },
};
