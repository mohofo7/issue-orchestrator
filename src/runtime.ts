import { builtinPlugin } from "./builtins.js";
import { type AppConfig, defaultModel, pickCommandEnv } from "./config/app-config.js";
import type { Logger } from "./core/logger.js";
import type { Runtime } from "./core/orchestrator.js";
import { loadPlugins, PluginRegistry } from "./plugins/registry.js";

/** Where the operator sets the key of each built-in provider. A plugin's provider finds its own. */
const KEY_SETTINGS: Record<string, string> = {
  anthropic: "`anthropic-api-key` in the workflow, or ANTHROPIC_API_KEY on a server",
  openai: "`openai-api-key` in the workflow, or OPENAI_API_KEY on a server",
};

/** Builds the runtime from operator config: built-ins first, then plugins, which may override them. */
export async function createRuntime(config: AppConfig, log: Logger): Promise<Runtime> {
  const registry = new PluginRegistry();
  await registry.use(builtinPlugin);
  await loadPlugins(registry, config.plugins);

  const model = defaultModel(config);
  if (!model) throw new Error(`No default model for provider "${config.provider}". Set ISSUEORCHESTRATOR_MODEL.`);
  const llm = registry.get(
    registry.providers,
    "provider",
    config.provider,
  )({ apiKey: config.apiKey ?? config.apiKeys[config.provider], baseUrl: config.baseUrl });
  const tracerFactory = registry.get(registry.tracers, "tracer", config.tracer);
  const sandboxFactory = registry.get(registry.sandboxes, "sandbox", config.sandbox);
  // Ignoring the image would run commands on the host for someone who expects a container.
  if (config.sandboxImage && config.sandbox === "local") {
    throw new Error('A sandbox image is set, but the sandbox is "local". Set the sandbox to "docker" too.');
  }

  return {
    commands: registry.commands,
    llm,
    defaultModel: model,
    selectProvider(name) {
      if (name === config.provider) return { llm, defaultModel: model };
      const factory = registry.get(registry.providers, "provider", name);
      const apiKey = config.apiKeys[name];
      const setting = KEY_SETTINGS[name];
      if (setting && !apiKey) throw new Error(`There is no API key for provider "${name}". Set ${setting}.`);
      return { llm: factory({ apiKey }), defaultModel: defaultModel(config, name) };
    },
    tracer: tracerFactory(),
    sandbox: sandboxFactory({ image: config.sandboxImage }),
    tools: registry.tools,
    commandEnv: pickCommandEnv(config.commandEnv, process.env),
    log,
  };
}
