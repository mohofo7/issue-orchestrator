import type { IssuePilotPlugin } from "../../src/plugins/types.js";

const plugin: IssuePilotPlugin = {
  name: "echo",
  setup(api) {
    api.addProvider("echo", () => ({
      name: "echo",
      generate: async (req) => ({
        text: `echo: ${req.messages.at(-1)?.content ?? ""}`,
        model: req.model,
        stopReason: "end_turn",
        usage: { inputTokens: 1, outputTokens: 1 },
      }),
    }));
  },
};

export default plugin;
