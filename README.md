# IssuePilot

An open-source AI coding teammate for GitHub. Add a label to an issue and IssuePilot writes a spec. Approve it and IssuePilot opens a draft PR. Every run is traced.

> **Status: early development.** The spec flow works today. The build flow, `/fix`, tracing, deploy guides and the dashboard are coming next.

## How it works

1. Add the `ai:spec` label to an issue. IssuePilot reads the issue and the relevant files, then comments with a spec: goal, approach, files to change, acceptance criteria and risks.
2. *(coming)* Comment `/approve` or add `ai:build`. IssuePilot works in an isolated checkout, runs your allowed test and lint commands, and opens a **draft** PR.
3. *(coming)* Start a PR review comment with `/fix` and IssuePilot updates the branch.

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

## Per-repo config

Add `.github/issuepilot.yml` to the target repo. Every field is optional and has a safe default; see [the example](.github/issuepilot.example.yml). Unknown keys are rejected, so typos show up as an error comment instead of being ignored. Secret files such as `.env` and `*.pem` are never read, whatever the config says.

## Plugins

Every moving part is a small interface: LLM providers, tracers, sandboxes and commands (see [`src/plugins/types.ts`](src/plugins/types.ts)). A plugin is an npm package that exports:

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
```

## Development

```bash
pnpm install
pnpm lint && pnpm typecheck && pnpm test && pnpm build
```

## License

MIT
