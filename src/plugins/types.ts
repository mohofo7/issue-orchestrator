/**
 * Extension points. Every pluggable part of IssuePilot is one of these small
 * interfaces. Built-ins implement them, and so can any npm package listed in
 * ISSUEPILOT_PLUGINS (see ./registry.ts).
 */
import type { IssuePilotEvent } from "../core/events.js";
import type { RepoConfig } from "../config/repo-config.js";
import type { GitHubClient } from "../github/client.js";
import type { Logger } from "../core/logger.js";

// ---------- LLM providers ----------

export interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

export interface LlmRequest {
  model: string;
  system: string;
  messages: ChatMessage[];
  maxTokens: number;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
}

export interface LlmResponse {
  text: string;
  model: string;
  usage: TokenUsage;
  stopReason: string;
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
  generation(name: string, request: LlmRequest, response: LlmResponse, costUsd?: number): void;
  end(result: { output?: unknown; error?: unknown }): Promise<void>;
}

export interface Tracer {
  readonly name: string;
  startTrace(name: string, metadata: Record<string, unknown>): Trace;
}

export type TracerFactory = () => Tracer;

// ---------- Sandbox (used by the build flow) ----------

export interface ExecResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

/** An isolated checkout of a repository that the agent can work in. */
export interface Workspace {
  readonly dir: string;
  exec(command: string, options: { timeoutMs: number }): Promise<ExecResult>;
  dispose(): Promise<void>;
}

export interface SandboxOptions {
  cloneUrl: string;
  token: string;
  ref: string;
}

export interface Sandbox {
  readonly name: string;
  createWorkspace(options: SandboxOptions): Promise<Workspace>;
}

export type SandboxFactory = () => Sandbox;

// ---------- Commands (what triggers IssuePilot) ----------

export interface CommandContext {
  event: IssuePilotEvent;
  config: RepoConfig;
  github: GitHubClient;
  llm: LlmProvider;
  model: string;
  trace: Trace;
  log: Logger;
}

export interface Command {
  readonly name: string;
  matches(event: IssuePilotEvent, config: RepoConfig): boolean;
  run(ctx: CommandContext): Promise<void>;
}

// ---------- Plugins ----------

export interface PluginApi {
  addProvider(name: string, factory: LlmProviderFactory): void;
  addTracer(name: string, factory: TracerFactory): void;
  addSandbox(name: string, factory: SandboxFactory): void;
  addCommand(command: Command): void;
}

export interface IssuePilotPlugin {
  name: string;
  setup(api: PluginApi): void | Promise<void>;
}
