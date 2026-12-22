import type { IssueOrchestratorPlugin } from "../../src/plugins/types.js";

const plugin: IssueOrchestratorPlugin = {
  name: "echo",
  setup(api) {
    api.addProvider("echo", () => ({
      name: "echo",
      generate: async (req) => {
        const last = req.messages.at(-1);
        return {
          text: `echo: ${last?.role === "user" ? last.content : ""}`,
          toolCalls: [],
          model: req.model,
          stopReason: "end",
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      },
    }));
  },
};

export default plugin;
