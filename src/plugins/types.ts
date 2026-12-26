/**
 * Extension points. Every pluggable part of IssueOrchestrator is one of these small
 * interfaces. Built-ins implement them, and so can any npm package listed in
 * ISSUEORCHESTRATOR_PLUGINS (see ./registry.ts).
 */
import type { IssueOrchestratorEvent } from "../core/events.js";
import type { McpCredentials } from "../config/mcp-credentials.js";
import type { ModelSettings, RepoConfig, StepConfig } from "../config/repo-config.js";
import type { GitHubClient } from "../github/client.js";
import type { Logger } from "../core/logger.js";
import type { AgentTool } from "../agent/tools.js";

// ---------- LLM providers ----------

export type { ModelSettings };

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

export interface LlmRequest extends ModelSettings {
  model: string;
  system: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
}

export interface TokenUsage {
  /** All input tokens, cached ones included. */
  inputTokens: number;
  outputTokens: number;
  /** The part of `inputTokens` read from the prompt cache. */
  cacheReadTokens?: number;
  /** The part of `inputTokens` written to the prompt cache. */
  cacheWriteTokens?: number;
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

export interface ExecOptions {
  timeoutMs: number;
  /** Added to the variables the sandbox itself sets. */
  env?: Record<string, string>;
  /**
   * Set for commands from the repo's config, which run the repo's code, so a sandbox should isolate them.
   * "setup" ones run before any "agent" one and need the network. Not set for IssueOrchestrator's own git calls.
   */
  repoCommand?: "setup" | "agent";
}

/**
 * An isolated checkout of a repository that the agent can work in.
 * `exec` takes an argv array and never goes through a shell.
 */
export interface Workspace {
  /** A folder on this machine. The agent's file tools use it directly. */
  readonly dir: string;
  exec(argv: string[], options: ExecOptions): Promise<ExecResult>;
  dispose(): Promise<void>;
}

export interface SandboxOptions {
  /** HTTPS clone URL, without credentials. */
  cloneUrl: string;
  /** Token used only for the clone. It is not stored in the workspace. */
  token: string;
  /** Branch to check out. */
  ref: string;
  /** True when no `repoCommand` will run, so the sandbox doesn't have to prepare for one. */
  noCommands?: boolean;
}

/** The operator's settings for the sandbox. */
export interface SandboxSettings {
  /** Container image for the repo's commands. */
  image?: string;
}

export interface Sandbox {
  readonly name: string;
  createWorkspace(options: SandboxOptions): Promise<Workspace>;
}

export type SandboxFactory = (settings: SandboxSettings) => Sandbox;

// ---------- Commands (what triggers IssueOrchestrator) ----------

export interface CommandContext {
  event: IssueOrchestratorEvent;
  /** The repo's settings, with the ones for this step applied. */
  config: StepConfig;
  github: GitHubClient;
  llm: LlmProvider;
  model: string;
  sandbox: Sandbox;
  /** The built-in tools plus any added by plugins. Each step picks from these. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  tools: AgentTool<any>[];
  /** Credentials for MCP servers, by address or command. Not set when MCP servers are off (server mode). */
  mcpCredentials?: McpCredentials;
  /** Extra environment variables for allowed commands, chosen by the operator. */
  commandEnv?: Record<string, string>;
  trace: Trace;
  log: Logger;
  /** This context with another step's settings and model, for a command that runs built-in steps. */
  forStep(step: string): CommandContext;
}

export interface Command {
  readonly name: string;
  matches(event: IssueOrchestratorEvent, config: RepoConfig): boolean;
  /** May return an event to handle next, for results that GitHub sends no usable event for. */
  run(ctx: CommandContext): Promise<IssueOrchestratorEvent | void>;
}

// ---------- Plugins ----------

export interface PluginApi {
  addProvider(name: string, factory: LlmProviderFactory): void;
  addTracer(name: string, factory: TracerFactory): void;
  addSandbox(name: string, factory: SandboxFactory): void;
  addCommand(command: Command): void;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  addTool(tool: AgentTool<any>): void;
}

export interface IssueOrchestratorPlugin {
  name: string;
  setup(api: PluginApi): void | Promise<void>;
}
