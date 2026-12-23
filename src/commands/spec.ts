import { modelSettings } from "../config/repo-config.js";
import { formatFooter, SPEC_MARKER } from "../core/comments.js";
import { gatherRepoContext } from "../core/repo-context.js";
import { estimateCostUsd } from "../llm/pricing.js";
import { buildSpecPrompt, SPEC_SYSTEM_PROMPT } from "../prompts/spec.js";
import type { Command } from "../plugins/types.js";

/** `ai:spec` label on an issue: read the issue and repo, post a spec comment. */
export const specCommand: Command = {
  name: "spec",

  matches(event, config) {
    return event.kind === "issue_labeled" && event.label === config.triggers.specLabel;
  },

  async run({ event, config, github, llm, model, trace }) {
    const started = Date.now();
    const issue = await trace.span("read_issue", () => github.getIssue(event.repo, event.issueNumber));
    const context = await trace.span("gather_context", () =>
      gatherRepoContext(github, event.repo, issue, config.ignorePaths),
    );

    const request = {
      model,
      system: SPEC_SYSTEM_PROMPT,
      messages: [{ role: "user" as const, content: buildSpecPrompt(issue, context, config.prompts.spec) }],
      ...modelSettings(config),
    };
    const startedAt = new Date();
    const response = await llm.generate(request);
    const costUsd = estimateCostUsd(model, response.usage);
    trace.generation("generate_spec", request, response, costUsd, startedAt);

    const cutOff = response.stopReason === "max_tokens";
    if (cutOff && !response.text) {
      throw new Error("The model used all of `maxOutputTokens` before it wrote the spec. Raise it, or lower `effort`.");
    }

    const footer = formatFooter({
      model: response.model,
      usage: response.usage,
      costUsd,
      durationMs: Date.now() - started,
      traceUrl: trace.url,
    });
    const body = [
      SPEC_MARKER,
      "### 🧭 IssueOrchestrator spec",
      "",
      response.text,
      ...(cutOff ? ["", "⚠️ This spec is cut off: the response hit `maxOutputTokens`."] : []),
      "",
      "---",
      `To build this, comment \`/approve\` or add the \`${config.triggers.buildLabel}\` label.`,
      "",
      footer,
    ].join("\n");
    await trace.span("post_comment", () => github.createComment(event.repo, event.issueNumber, body));
  },
};
