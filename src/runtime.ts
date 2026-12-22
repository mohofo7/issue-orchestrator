import { builtinPlugin } from "./builtins.js";
import { type AppConfig, defaultModel } from "./config/app-config.js";
import type { Logger } from "./core/logger.js";
import type { Runtime } from "./core/orchestrator.js";
import { loadPlugins, PluginRegistry } from "./plugins/registry.js";
import { Settings } from "./settings/settings.js";

/** Builds the runtime from operator config: built-ins first, then plugins, which may override them. */
export async function createRuntime(config: AppConfig, log: Logger): Promise<Runtime> {
  const registry = new PluginRegistry();
  await registry.use(builtinPlugin);
  await loadPlugins(registry, config.plugins);

  const providerFactory = registry.get(registry.providers, "provider", config.provider);
  const tracerFactory = registry.get(registry.tracers, "tracer", config.tracer);
  const sandboxFactory = registry.get(registry.sandboxes, "sandbox", config.sandbox);

  let settings: Settings | undefined;
  if (config.settings) {
    const { databaseUrl, secret } = config.settings;
    const openStore = registry.get(registry.stores, "database", databaseUrl.split(":")[0]!);
    settings = new Settings(await openStore(databaseUrl), secret);
  }

  return {
    commands: registry.commands,
    llm: providerFactory({ apiKey: config.apiKey, baseUrl: config.baseUrl }),
    defaultModel: defaultModel(config),
    tracer: tracerFactory(),
    sandbox: sandboxFactory(),
    tools: registry.tools,
    settings,
    log,
  };
}
