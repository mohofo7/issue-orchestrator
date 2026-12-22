/**
 * Extension points. Every pluggable part of IssueOrchestrator is one of these small
 * interfaces. Built-ins implement them, and so can any npm package listed in
 * ISSUEORCHESTRATOR_PLUGINS (see ./registry.ts).
 */
import type { IssueOrchestratorEvent } from "../core/events.js";
import type { RepoConfig } from "../config/repo-config.js";
import type { GitHubClient } from "../github/client.js";
import type { Logger } from "../core/logger.js";
import type { McpServer } from "../agent/mcp.js";
import type { Skill } from "../agent/skills.js";
import type { AgentTool } from "../agent/tools.js";

// ---------- LLM providers ----------

export interface ToolCall {
  id: string;
  name: string;
  input: unknown;
}

export interface ToolResult {
  toolCallId: string;
  content: string;
  isError: boolean;
}

/**
 * Provider-neutral conversation. An assistant message may carry `raw`, the
 * provider's own message, so the provider can send it back unchanged (Anthropic
 * needs this for thinking blocks).
 */
export type ChatMessage =
  | { role: "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[]; raw?: unknown }
  | { role: "tool"; results: ToolResult[] };

export interface ToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the tool's input object. */
  inputSchema: Record<string, unknown>;
}

export interface LlmRequest {
  model: string;
  system: string;
  messages: ChatMessage[];
  maxTokens: number;
  tools?: ToolSpec[];
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface LlmResponse {
  text: string;
  toolCalls: ToolCall[];
  model: string;
  usage: TokenUsage;
  /** "end" when the model is done, "tool_use" when it wants tools run, "max_tokens" when cut off. */
  stopReason: "end" | "tool_use" | "max_tokens" | "other";
  /** The provider's own assistant message, echoed back in the next request. */
  raw?: unknown;
}

export interface LlmProvider {
  readonly name: string;
  generate(request: LlmRequest): Promise<LlmResponse>;
}

export interface LlmProviderOptions {
  apiKey?: string;
  /** Custom endpoint, e.g. an OpenAI-compatible server. */
  baseUrl?: string;
}

export type LlmProviderFactory = (options: LlmProviderOptions) => LlmProvider;

// ---------- Tracing ----------

export interface Trace {
  /** Link to the trace in the tracing UI, if the tracer has one. */
  readonly url?: string;
  span<T>(name: string, fn: () => Promise<T>, input?: unknown): Promise<T>;
  /** Records one model call that started at `startedAt` and just finished. */
  generation(
    name: string,
    request: LlmRequest,
    response: LlmResponse,
    costUsd: number | undefined,
    startedAt: Date,
  ): void;
  end(result: { output?: unknown; error?: unknown }): Promise<void>;
}

export interface Tracer {
  readonly name: string;
  startTrace(name: string, metadata: Record<string, unknown>): Promise<Trace>;
}

export type TracerFactory = () => Tracer;

// ---------- Sandbox (used by the build flow) ----------

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/**
 * An isolated checkout of a repository that the agent can work in.
 * `exec` takes an argv array and never goes through a shell.
 */
export interface Workspace {
  readonly dir: string;
  exec(argv: string[], options: { timeoutMs: number; env?: Record<string, string> }): Promise<ExecResult>;
  dispose(): Promise<void>;
}

export interface SandboxOptions {
  /** HTTPS clone URL, without credentials. */
  cloneUrl: string;
  /** Token used only for the clone. It is not stored in the workspace. */
  token: string;
  /** Branch to check out. */
  ref: string;
}

export interface Sandbox {
  readonly name: string;
  createWorkspace(options: SandboxOptions): Promise<Workspace>;
}

export type SandboxFactory = () => Sandbox;

// ---------- Settings store (used by the dashboard) ----------

export interface SettingsRecord {
  key: string;
  /** JSON text. */
  value: string;
  /** GitHub login of the person who last saved it. */
  updatedBy: string;
  /** ISO 8601 time. */
  updatedAt: string;
}

/** Stores small JSON values by scope and key. */
export interface SettingsStore {
  list(scope: string): Promise<SettingsRecord[]>;
  set(scope: string, key: string, value: string, updatedBy: string): Promise<void>;
  delete(scope: string, key: string): Promise<void>;
  close(): Promise<void>;
}

/** Opens the database at `url`. Factories are registered by URL scheme, such as `sqlite`. */
export type SettingsStoreFactory = (url: string) => Promise<SettingsStore>;

// ---------- Commands (what triggers IssueOrchestrator) ----------

export interface CommandContext {
  event: IssueOrchestratorEvent;
  config: RepoConfig;
  github: GitHubClient;
  llm: LlmProvider;
  model: string;
  sandbox: Sandbox;
  /** Tools the build agent can use: the built-ins plus any added by plugins. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools: AgentTool<any>[];
  /** Skills and MCP servers set up in the dashboard for this repo. */
  skills: Skill[];
  mcpServers: McpServer[];
  trace: Trace;
  log: Logger;
}

export interface Command {
  readonly name: string;
  matches(event: IssueOrchestratorEvent, config: RepoConfig): boolean;
  run(ctx: CommandContext): Promise<void>;
}

// ---------- Plugins ----------

export interface PluginApi {
  addProvider(name: string, factory: LlmProviderFactory): void;
  addTracer(name: string, factory: TracerFactory): void;
  addSandbox(name: string, factory: SandboxFactory): void;
  addStore(scheme: string, factory: SettingsStoreFactory): void;
  addCommand(command: Command): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  addTool(tool: AgentTool<any>): void;
}

export interface IssueOrchestratorPlugin {
  name: string;
  setup(api: PluginApi): void | Promise<void>;
}
