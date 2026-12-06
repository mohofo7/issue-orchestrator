# IssuePilot

An open-source AI coding teammate for GitHub. Add a label to an issue and IssuePilot writes a spec. Approve it and IssuePilot opens a draft PR. Every run is traced.

> **Status: early development.** Specs, builds, `/fix` and Langfuse tracing work today. Deploy guides, a release and the dashboard are coming next.

## How it works

1. Add the `ai:spec` label to an issue. IssuePilot reads the issue and the relevant files, then comments with a spec: goal, approach, files to change, acceptance criteria and risks.
2. Comment `/approve` or add `ai:build`. IssuePilot clones the repo into a fresh temp folder, lets an agent read, edit and search the code and run your allowed commands, then pushes to `issuepilot/<issue-number>` and opens a **draft** PR with a summary and the results of your allowed commands.
3. Start a review comment on one of its PRs with `/fix` (inline on the diff, or in the PR conversation), followed by what to change. IssuePilot reacts with 👀, pushes a new commit to the same branch, and replies with what it changed and the check results.
4. With tracing on, every run is a Langfuse trace, and every comment links to it.

Only people with write access to the repo can trigger it. It never pushes to the default branch.

## Two ways to run it

| | Server mode | Action mode |
|---|---|---|
| Runs on | Any server that runs Node 22 or Docker | Your repo's GitHub Actions runners |
| Posts as | Your own GitHub App | `github-actions[bot]` |
| Needs | A registered GitHub App and a host | Only a workflow file and an API key secret |

Both modes share the same core, so they behave the same way.

### Action mode (quickest, available from the first release)

```yaml
# .github/workflows/issuepilot.yml
name: IssuePilot
on:
  issues:
    types: [labeled]
  issue_comment:
    types: [created]
  pull_request_review_comment:
    types: [created]
permissions:
  contents: write
  issues: write
  pull-requests: write
jobs:
  issuepilot:
    runs-on: ubuntu-latest
    steps:
      - uses: mohofo7/issue-pilot@v0 # published with the first release
        with:
          api-key: ${{ secrets.ANTHROPIC_API_KEY }}
```

### Server mode

```bash
cp .env.example .env   # fill in your GitHub App and provider settings
pnpm install && pnpm build && pnpm start
```

Point your GitHub App's webhook URL at `https://<your-host>/api/github/webhooks`. `GET /healthz` returns `ok`.

## Models

| Provider | Setting | Notes |
|---|---|---|
| Anthropic (default) | `ISSUEPILOT_PROVIDER=anthropic` | Default model `claude-sonnet-5-5` |
| OpenAI | `ISSUEPILOT_PROVIDER=openai` | Set `ISSUEPILOT_MODEL` |
| Any OpenAI-compatible server | `ISSUEPILOT_PROVIDER=openai` + `ISSUEPILOT_BASE_URL` | OpenRouter, Ollama, vLLM, LM Studio... |

## Tracing

Set `ISSUEPILOT_TRACER=langfuse` plus `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` (or the `tracer` and `langfuse-*` inputs in Action mode). Langfuse Cloud and self-hosted Langfuse both work; set `LANGFUSE_BASE_URL` for self-hosted.

Each run becomes one trace with:
- one span per step (reading the issue, creating the workspace, staging, checks, push...),
- one tool observation per tool call, with its input and result,
- one generation per model call, with tokens, cost and latency,
- errors marked on the span where they happened.

Traces include prompts and the repository code the agent read, so use a Langfuse project you trust with that code. Tokens and API keys are never sent.

## Per-repo config

Add `.github/issuepilot.yml` to the target repo. Every field is optional and has a safe default; see [the example](.github/issuepilot.example.yml). Unknown keys are rejected, so typos show up as an error comment instead of being ignored. Secret files such as `.env` and `*.pem` are never read, whatever the config says.

## Safety

- Only users with write access can trigger IssuePilot, and bots are ignored.
- It only pushes to `issuepilot/<issue-number>`, never force-pushes, and only opens draft PRs.
- Each run has hard limits on iterations, tokens and cost (`maxIterations`, `maxTokensPerRun`, `maxCostUsd`).
- The agent's file tools can't leave the checkout (no `..`, absolute paths or symlinks out), and can't touch `.git`, `.env*`, `*.pem` or your `ignorePaths`. Such files are also never committed.
- Commands must match an entry in `allowedCommands` exactly. They run without a shell, with a timeout, and with a clean environment that holds none of IssuePilot's secrets.
- The git token is passed per command and never written into the checkout.
- The built-in `local` sandbox runs commands on the host, with network access. For untrusted repos, use a container sandbox plugin.
- In Action mode, pushes made with `GITHUB_TOKEN` don't start other workflows, so CI won't run on the draft PR until someone pushes to it. A GitHub App or a personal token avoids this.

## Plugins

Every moving part is a small interface: LLM providers, tracers, sandboxes, agent tools and commands (see [`src/plugins/types.ts`](src/plugins/types.ts)). A plugin is an npm package that exports:

```ts
import type { IssuePilotPlugin } from "issuepilot";

export default {
  name: "my-plugin",
  setup(api) {
    api.addProvider("my-llm", (options) => ({ name: "my-llm", generate: async (req) => { /* ... */ } }));
  },
} satisfies IssuePilotPlugin;
```

Enable it with `ISSUEPILOT_PLUGINS=my-plugin` (server) or the `plugins` input (Action). Plugins load only from operator settings, never from a target repo's config, so a pull request can't make IssuePilot run new code.

## Architecture

```
webhook server ─┐
                ├─> toIssuePilotEvent ─> orchestrator ─> command (spec, build, fix...) ─> LLM provider / GitHub client / sandbox
GitHub Action ──┘                         (config, permission check, tracing, errors)

build command ─> sandbox workspace ─> agent loop (LLM ⇄ tools, with limits) ─> commit ─> push ─> draft PR
```

## Development

```bash
pnpm install
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

## License

MIT
