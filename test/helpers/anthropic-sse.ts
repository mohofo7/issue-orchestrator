import type { ServerResponse } from "node:http";

interface FakeMessage {
  content: Record<string, unknown>[];
  stop_reason: string;
  usage: Record<string, number>;
}

/** Answers like Anthropic's streaming API, sending `message` as its events. */
export function sendAnthropicStream(res: ServerResponse, message: FakeMessage & Record<string, unknown>) {
  const { content, stop_reason, usage } = message;
  const events: Record<string, unknown>[] = [
    { type: "message_start", message: { ...message, content: [], stop_reason: null } },
    ...content.flatMap((block, index) => {
      const isTool = block.type === "tool_use";
      return [
        { type: "content_block_start", index, content_block: isTool ? { ...block, input: {} } : block },
        ...(isTool
          ? [
              {
                type: "content_block_delta",
                index,
                delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
              },
            ]
          : []),
        { type: "content_block_stop", index },
      ];
    }),
    {
      type: "message_delta",
      delta: { stop_reason, stop_sequence: null },
      usage: { output_tokens: usage.output_tokens },
    },
    { type: "message_stop" },
  ];
  res
    .writeHead(200, { "content-type": "text/event-stream" })
    .end(events.map((e) => `event: ${e.type as string}\ndata: ${JSON.stringify(e)}\n\n`).join(""));
}
