import type { AgentTool } from "../agent/tools.js";
import type {
  Command,
  IssueOrchestratorPlugin,
  LlmProviderFactory,
  PluginApi,
  SandboxFactory,
  TracerFactory,
} from "./types.js";

export class PluginRegistry implements PluginApi {
  readonly providers = new Map<string, LlmProviderFactory>();
  readonly tracers = new Map<string, TracerFactory>();
  readonly sandboxes = new Map<string, SandboxFactory>();
  readonly commands: Command[] = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  readonly tools: AgentTool<any>[] = [];

  addProvider(name: string, factory: LlmProviderFactory): void {
    this.providers.set(name, factory);
  }

  addTracer(name: string, factory: TracerFactory): void {
    this.tracers.set(name, factory);
  }

  addSandbox(name: string, factory: SandboxFactory): void {
    this.sandboxes.set(name, factory);
  }

  addCommand(command: Command): void {
    this.commands.push(command);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  addTool(tool: AgentTool<any>): void {
    // A plugin may replace a built-in tool by registering one with the same name.
    const index = this.tools.findIndex((t) => t.name === tool.name);
    if (index >= 0) this.tools[index] = tool;
    else this.tools.push(tool);
  }

  async use(plugin: IssueOrchestratorPlugin): Promise<void> {
    await plugin.setup(this);
  }

  get<T>(map: Map<string, T>, kind: string, name: string): T {
    const value = map.get(name);
    if (!value) {
      const known = [...map.keys()].join(", ") || "none";
      throw new Error(
        `Unknown ${kind} "${name}". Available: ${known}. Is its plugin listed in ISSUEORCHESTRATOR_PLUGINS?`,
      );
    }
    return value;
  }
}

function isPlugin(value: unknown): value is IssueOrchestratorPlugin {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as IssueOrchestratorPlugin).name === "string" &&
    typeof (value as IssueOrchestratorPlugin).setup === "function"
  );
}

/**
 * Loads plugins by npm package name (or file path), or "langgraph" for the one that ships with us. Plugin names come only from
 * the operator's environment, never from a target repository's config, so a pull
 * request can't make the server run new code.
 */
export async function loadPlugins(registry: PluginRegistry, specifiers: string[]): Promise<void> {
  for (const specifier of specifiers) {
    // Ships with IssueOrchestrator, but its libraries load only for those who turn it on.
    const mod: Record<string, unknown> =
      specifier === "langgraph" ? await import("./langgraph.js") : await import(specifier);
    const plugin = mod.default ?? mod.plugin;
    if (!isPlugin(plugin)) {
      throw new Error(`"${specifier}" is not an IssueOrchestrator plugin: export default { name, setup(api) }.`);
    }
    await registry.use(plugin);
  }
}
