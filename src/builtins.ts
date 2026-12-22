import { builtinTools } from "./agent/tools.js";
import { buildCommand } from "./commands/build.js";
import { fixCommand } from "./commands/fix.js";
import { specCommand } from "./commands/spec.js";
import { createAnthropicProvider } from "./llm/anthropic.js";
import { createOpenAiProvider } from "./llm/openai.js";
import type { IssueOrchestratorPlugin } from "./plugins/types.js";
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
    // Imported on demand: Action mode never opens a database.
    api.addStore("sqlite", async (url) => (await import("./settings/sqlite.js")).createSqliteStore(url));
    for (const scheme of ["postgres", "postgresql"]) {
      api.addStore(scheme, async (url) => (await import("./settings/postgres.js")).createPostgresStore(url));
    }
    api.addCommand(specCommand);
    api.addCommand(buildCommand);
    api.addCommand(fixCommand);
    for (const tool of builtinTools) api.addTool(tool);
  },
};
