/**
 * Both providers against a local fake API, checking that tool calls and tool
 * results map to each provider's wire format and back.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAnthropicProvider } from "../src/llm/anthropic.js";
import { createOpenAiProvider } from "../src/llm/openai.js";
import type { ChatMessage, LlmRequest } from "../src/plugins/types.js";
import { sendAnthropicStream } from "./helpers/anthropic-sse.js";

let server: Server;
let baseUrl = "";
const bodies: Record<string, unknown>[] = [];
let reply: unknown;

beforeAll(async () => {
  server = createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    bodies.push(JSON.parse(data));
    if (req.url === "/v1/messages") return sendAnthropicStream(res, reply as Parameters<typeof sendAnthropicStream>[1]);
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
  });
  await new Promise<void>((r) => server.listen(0, r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((r) => server.close(() => r())));

const tools = [{ name: "read_file", description: "Read", inputSchema: { type: "object", properties: {} } }];

describe("anthropic provider", () => {
  it("returns tool calls and sends the raw assistant content back unchanged", async () => {
    const content = [
      { type: "thinking", thinking: "", signature: "sig" },
      { type: "tool_use", id: "tu_1", name: "read_file", input: { path: "a" } },
    ];
    reply = {
      id: "m",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5-5",
      content,
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 90 },
    };
    const llm = createAnthropicProvider({ apiKey: "k", baseUrl });
    const request: LlmRequest = {
      model: "claude-sonnet-5-5",
      system: "s",
      maxTokens: 100,
      tools,
      messages: [{ role: "user", content: "go" }],
    };
    const res = await llm.generate(request);
    expect(res).toMatchObject({
      stopReason: "tool_use",
      toolCalls: [{ id: "tu_1", name: "read_file", input: { path: "a" } }],
      usage: { inputTokens: 100, outputTokens: 5, cacheReadTokens: 90 },
    });

    const messages: ChatMessage[] = [
      ...request.messages,
      { role: "assistant", content: res.text, toolCalls: res.toolCalls, raw: res.raw },
      { role: "tool", results: [{ toolCallId: "tu_1", content: "file text", isError: false }] },
    ];
    await llm.generate({ ...request, messages });
    const sent = bodies.at(-1) as { messages: unknown[]; tools: { input_schema: unknown }[] };
    expect(sent.messages[1]).toEqual({ role: "assistant", content });
    expect(sent.messages[2]).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "tu_1", content: "file text", is_error: false }],
    });
    expect(sent.tools[0]!.input_schema).toEqual(tools[0]!.inputSchema);
  });
});

describe("model settings", () => {
  const request = { system: "s", maxTokens: 100, messages: [{ role: "user" as const, content: "go" }] };

  it("sends Claude only the settings that are set", async () => {
    reply = { model: "m", content: [], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } };
    const llm = createAnthropicProvider({ apiKey: "k", baseUrl });
    const sent = async (extra: Partial<LlmRequest>, model = "claude-opus-5-6") => {
      await llm.generate({ ...request, model, ...extra });
      const { thinking, output_config, cache_control } = bodies.at(-1)!;
      return { thinking, output_config, cache_control };
    };
    expect(await sent({})).toEqual({});
    expect(await sent({ thinking: "on", effort: "high", cache: "1h" })).toEqual({
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
      cache_control: { type: "ephemeral", ttl: "1h" },
    });
    expect(await sent({ thinking: "off", cache: "off" }, "claude-haiku-5-5")).toEqual({
      thinking: { type: "disabled" },
    });
    expect(await sent({ thinking: "off" }, "claude-sonnet-5-5")).toEqual({ thinking: { type: "between_tools" } });
  });

  it("maps thinking and effort to reasoning_effort for OpenAI", async () => {
    reply = { model: "m", choices: [{ finish_reason: "stop", message: { content: "ok" } }] };
    const llm = createOpenAiProvider({ baseUrl });
    const sent = async (extra: Partial<LlmRequest>) => {
      await llm.generate({ ...request, model: "m", ...extra });
      return bodies.at(-1)!.reasoning_effort;
    };
    expect(await sent({ thinking: "on", cache: "5m" })).toBeUndefined();
    expect(await sent({ effort: "low" })).toBe("low");
    expect(await sent({ thinking: "off", effort: "low" })).toBe("none");
  });
});

describe("openai provider", () => {
  it("maps tool calls both ways for OpenAI-compatible servers", async () => {
    reply = {
      id: "c",
      object: "chat.completion",
      created: 0,
      model: "llama3",
      choices: [
        {
          index: 0,
          finish_reason: "tool_calls",
          message: {
            role: "assistant",
            content: null,
            tool_calls: [
              { id: "call_1", type: "function", function: { name: "read_file", arguments: '{"path":"a"}' } },
            ],
          },
        },
      ],
      usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
    };
    const llm = createOpenAiProvider({ baseUrl });
    const res = await llm.generate({
      model: "llama3",
      system: "s",
      maxTokens: 100,
      tools,
      messages: [{ role: "user", content: "go" }],
    });
    expect(res).toMatchObject({
      stopReason: "tool_use",
      toolCalls: [{ id: "call_1", name: "read_file", input: { path: "a" } }],
      usage: { inputTokens: 7, outputTokens: 3 },
    });
    expect(bodies.at(-1)).toMatchObject({ max_tokens: 100, tools: [{ type: "function" }] });

    await llm.generate({
      model: "llama3",
      system: "s",
      maxTokens: 100,
      messages: [
        { role: "user", content: "go" },
        { role: "assistant", content: "", toolCalls: res.toolCalls },
        { role: "tool", results: [{ toolCallId: "call_1", content: "nope", isError: true }] },
      ],
    });
    const sent = bodies.at(-1) as { messages: unknown[] };
    expect(sent.messages.slice(2)).toEqual([
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "call_1", type: "function", function: { name: "read_file", arguments: '{"path":"a"}' } }],
      },
      { role: "tool", tool_call_id: "call_1", content: "Error: nope" },
    ]);
  });
});
