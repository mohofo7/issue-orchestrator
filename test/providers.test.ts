/**
 * Both providers against a local fake API, checking that tool calls and tool
 * results map to each provider's wire format and back.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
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

describe("OpenAI's own API", () => {
  afterEach(() => vi.unstubAllGlobals());

  const request: LlmRequest = {
    model: "gpt",
    system: "s",
    maxTokens: 100,
    effort: "high",
    tools,
    messages: [{ role: "user", content: "go" }],
  };

  /** Plays api.openai.com, answering each call with one event. */
  function fakeOpenAi(event: Record<string, unknown>) {
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
      sent.push({ url, body: JSON.parse(init.body as string) });
      return new Response(`event: ${event.type as string}\ndata: ${JSON.stringify(event)}\n\n`, {
        headers: { "content-type": "text/event-stream" },
      });
    });
    return sent;
  }

  const output = [
    { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "secret" },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "Reading." }] },
    { type: "function_call", call_id: "call_1", name: "read_file", arguments: '{"path":"a"}' },
  ];
  const usage = { input_tokens: 90, output_tokens: 5, input_tokens_details: { cached_tokens: 60 } };

  it("uses the Responses API and sends earlier output back unchanged", async () => {
    const sent = fakeOpenAi({ type: "response.completed", response: { model: "gpt", output, usage } });
    const llm = createOpenAiProvider({ apiKey: "k" });
    const res = await llm.generate(request);
    expect(res).toMatchObject({
      text: "Reading.",
      stopReason: "tool_use",
      toolCalls: [{ id: "call_1", name: "read_file", input: { path: "a" } }],
      usage: { inputTokens: 90, outputTokens: 5, cacheReadTokens: 60 },
    });
    expect(sent[0]).toMatchObject({
      url: "https://api.openai.com/v1/responses",
      body: {
        store: false,
        instructions: "s",
        max_output_tokens: 100,
        reasoning: { effort: "high" },
        tools: [{ type: "function", name: "read_file", strict: false }],
      },
    });

    await llm.generate({
      ...request,
      messages: [
        ...request.messages,
        { role: "assistant", content: res.text, toolCalls: res.toolCalls, raw: res.raw },
        { role: "tool", results: [{ toolCallId: "call_1", content: "nope", isError: true }] },
      ],
    });
    expect(sent[1]!.body.input).toEqual([
      { role: "user", content: "go" },
      ...output,
      { type: "function_call_output", call_id: "call_1", output: "Error: nope" },
    ]);
  });

  it("reports a cut-off response and a failed one", async () => {
    const response = { model: "gpt", output, usage, incomplete_details: { reason: "max_output_tokens" } };
    fakeOpenAi({ type: "response.incomplete", response });
    expect((await createOpenAiProvider({ apiKey: "k" }).generate(request)).stopReason).toBe("max_tokens");
    fakeOpenAi({ type: "response.failed", response: { error: { message: "overloaded" } } });
    await expect(createOpenAiProvider({ apiKey: "k" }).generate(request)).rejects.toThrow("overloaded");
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
