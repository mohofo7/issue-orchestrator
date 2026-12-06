import { specCommand } from "./commands/spec.js";
import { createAnthropicProvider } from "./llm/anthropic.js";
import { createOpenAiProvider } from "./llm/openai.js";
import type { IssuePilotPlugin } from "./plugins/types.js";
import { noopTracer } from "./tracing/noop.js";

/** Everything IssuePilot ships with is registered the same way a plugin would be. */
export const builtinPlugin: IssuePilotPlugin = {
  name: "issuepilot-builtins",
  setup(api) {
    api.addProvider("anthropic", createAnthropicProvider);
    api.addProvider("openai", createOpenAiProvider);
    api.addTracer("none", () => noopTracer);
    api.addCommand(specCommand);
  },
};
