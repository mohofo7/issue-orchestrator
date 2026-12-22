import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
import { runAgent } from "../src/agent/loop.js";
import { builtinTools, type ToolContext } from "../src/agent/tools.js";
import { makeIgnoreMatcher } from "../src/core/repo-context.js";
import { noopTracer } from "../src/tracing/noop.js";
import { scriptedLlm, type Step } from "./helpers/scripted-llm.js";

async function run(
  steps: Step[],
  limits = { maxIterations: 10, maxTokens: 1_000_000, maxCostUsd: 5 },
  model = "claude-sonnet-5-5",
) {
  const dir = await mkdtemp(`${tmpdir()}/issueorchestrator-loop-`);
  const toolContext: ToolContext = {
    workspace: {
      dir,
      exec: async () => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false }),
      dispose: async () => {},
    },
    isIgnored: makeIgnoreMatcher([]),
    allowedCommands: [],
    commandTimeoutMs: 1000,
  };
  const llm = scriptedLlm(steps);
  const result = await runAgent({
    llm,
    model,
    system: "sys",
    task: "do it",
    tools: builtinTools,
    toolContext,
    limits,
    trace: await noopTracer.startTrace("t", {}),
  });
  return { result, llm };
}

describe("runAgent", () => {
  it("runs tools until the model stops, and returns its summary", async () => {
    const { result, llm } = await run([
      { toolCalls: [{ name: "write_file", input: { path: "a.txt", content: "hello" } }] },
      { toolCalls: [{ name: "read_file", input: { path: "a.txt" } }] },
      { text: "- Added a.txt" },
    ]);
    expect(result).toMatchObject({ summary: "- Added a.txt", stoppedBy: "done", iterations: 3, toolCalls: 2 });
    expect(result.usage).toEqual({ inputTokens: 300, outputTokens: 30 });
    const last = llm.requests[2]!.messages.at(-1)!;
    expect(last).toMatchObject({ role: "tool", results: [{ content: "hello", isError: false }] });
    expect(llm.requests[0]!.tools!.map((t) => t.name)).toEqual([
      "read_file",
      "write_file",
      "list_files",
      "search",
      "run_command",
    ]);
  });

  it("returns bad input and unknown tools to the model as errors instead of crashing", async () => {
    const { result, llm } = await run([
      {
        toolCalls: [
          { name: "read_file", input: { nope: 1 } },
          { name: "rm_rf", input: {} },
        ],
      },
      { text: "done" },
    ]);
    expect(result.stoppedBy).toBe("done");
    const results = llm.requests[1]!.messages.at(-1);
    expect(results).toMatchObject({
      role: "tool",
      results: [
        { isError: true, content: expect.stringMatching(/Invalid input/) },
        { isError: true, content: 'Unknown tool "rm_rf".' },
      ],
    });
  });

  const forever: Step[] = [{ toolCalls: [{ name: "list_files", input: {} }], usage: [100_000, 1000] }];

  it("stops at the iteration limit", async () => {
    const { result } = await run(forever, { maxIterations: 3, maxTokens: 10_000_000, maxCostUsd: 100 });
    expect(result).toMatchObject({ stoppedBy: "max_iterations", iterations: 3 });
  });

  it("stops at the token limit", async () => {
    const { result } = await run(forever, { maxIterations: 50, maxTokens: 250_000, maxCostUsd: 100 });
    expect(result).toMatchObject({ stoppedBy: "max_tokens", iterations: 3 });
  });

  it("stops at the cost limit", async () => {
    // Each step costs 100k * $2/M + 1k * $10/M = $0.21
    const { result } = await run(forever, { maxIterations: 50, maxTokens: 10_000_000, maxCostUsd: 0.5 });
    expect(result).toMatchObject({ stoppedBy: "max_cost", iterations: 3 });
    expect(result.costUsd).toBeCloseTo(0.63);
  });

  it("can't track cost for unknown models but still enforces tokens", async () => {
    const { result } = await run(
      forever,
      { maxIterations: 50, maxTokens: 250_000, maxCostUsd: 0.01 },
      "my-local-model",
    );
    expect(result.stoppedBy).toBe("max_tokens");
    expect(result.costUsd).toBeUndefined();
  });
});
