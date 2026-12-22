# IssueOrchestrator

**An open-source AI coding teammate for GitHub.** Label an issue and IssueOrchestrator writes a spec. Approve it and IssueOrchestrator opens a draft PR. Ask for changes with `/fix`. Every run is traced, with tokens and cost.

[![CI](https://github.com/mohofo7/issue-orchestrator/actions/workflows/ci.yml/badge.svg)](https://github.com/mohofo7/issue-orchestrator/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![IssueOrchestrator demo: a labeled issue gets a spec, /approve opens a draft PR, and a /fix review comment updates the branch](docs/demo.gif)

<sub>The demo was recorded when the project was called IssuePilot.</sub>

**See it in action:** [issueorchestrator-demo](https://github.com/mohofo7/issueorchestrator-demo) is a small JS library run by IssueOrchestrator in Action mode. Follow [issue #1](https://github.com/mohofo7/issueorchestrator-demo/issues/1) from spec to [draft PR #4](https://github.com/mohofo7/issueorchestrator-demo/pull/4) and its `/fix` review thread.

> [!IMPORTANT]
> **Upgrading from IssuePilot (v0.1.x)?** The old names no longer work. In each repo, use `uses: mohofo7/issue-orchestrator@v0` and rename `.github/issuepilot.yml` to `.github/issueorchestrator.yml`. Servers: rename the `ISSUEPILOT_*` variables to `ISSUEORCHESTRATOR_*` and pull `ghcr.io/mohofo7/issue-orchestrator`. `/fix` doesn't work on draft PRs opened from `issuepilot/*` branches, so finish those first.

- **Spec first.** Add the `ai:spec` label and IssueOrchestrator comments with a goal, approach, files to change, acceptance criteria and risks.
- **Draft PRs, never pushes to main.** `/approve` makes it implement the spec in an isolated checkout, run your tests, and open a **draft** PR.
- **Review loop.** Start a review comment with `/fix` and it pushes a new commit and replies in the thread.
- **Observable.** Each run is a [Langfuse](https://langfuse.com) trace: every step, tool call and model call, with tokens, cost, latency and errors.
- **Your models.** Claude (default `claude-sonnet-5-5`), OpenAI, or any OpenAI-compatible server (OpenRouter, Ollama, vLLM...).
- **Runs where you want.** As a GitHub Action with no server, or as a GitHub App on any host (Docker, Fly.io, Railway, a VPS).
- **Pluggable.** Swap the model provider, sandbox, tracer, agent tools or commands with small plugins.

## Contents

- [How it works](#how-it-works)
- [Quick start: GitHub Action](#quick-start-github-action)
- [Self-hosting: GitHub App](#self-hosting-github-app)
- [Configuration](#configuration)
- [Tracing](#tracing)
- [Plugins](#plugins)
- [Architecture](#architecture)
- [Design decisions and tradeoffs](#design-decisions-and-tradeoffs)
- [Security](#security)
- [Development](#development)

## How it works

| You do                                    | IssueOrchestrator does                                                                                                                                        |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add the `ai:spec` label to an issue       | Reads the issue and the relevant files, then comments with a spec                                                                                             |
| Comment `/approve` (or add `ai:build`)    | Clones the repo into a temp workspace, implements the spec with an agent, runs your allowed commands, pushes `issueorchestrator/<issue>` and opens a draft PR |
| Start a PR review comment with `/fix ...` | Reacts 👀, updates the same branch with a new commit, and replies with what changed                                                                           |

Only people with write access to the repo can trigger it. Every comment ends with the model, tokens, cost, duration and a trace link.

## Quick start: GitHub Action

No server needed. IssueOrchestrator runs on your repo's own Actions runners.

1. Add your model API key as a repository secret, for example `ANTHROPIC_API_KEY` (Settings → Secrets and variables → Actions).
2. Let Actions open pull requests: Settings → Actions → General → Workflow permissions → tick **Allow GitHub Actions to create and approve pull requests**. Without it, builds push their branch but can't open the draft PR.
3. Add `.github/workflows/issueorchestrator.yml`:

```yaml
name: IssueOrchestrator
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
concurrency:
  group: issueorchestrator-${{ github.event.issue.number || github.event.pull_request.number }}
jobs:
  issueorchestrator:
    runs-on: ubuntu-latest
    timeout-minutes: 30
    steps:
      - uses: actions/setup-node@v5 # gives the agent Node for running your tests
        with:
          node-version: 22
      - uses: mohofo7/issue-orchestrator@v0
        with:
          api-key: ${{ secrets.ANTHROPIC_API_KEY }}
          # provider: openai            # or any OpenAI-compatible server:
          # base-url: https://openrouter.ai/api/v1
          # model: some/model
          # tracer: langfuse
          # langfuse-public-key: ${{ secrets.LANGFUSE_PUBLIC_KEY }}
          # langfuse-secret-key: ${{ secrets.LANGFUSE_SECRET_KEY }}
```

4. Create the labels `ai:spec` and `ai:build`, then add `ai:spec` to an issue.

In Action mode, comments and PRs come from `github-actions[bot]`. Pushes made with the workflow's `GITHUB_TOKEN` don't start other workflows, so your CI won't run on the draft PR until someone pushes to it. Use a GitHub App (below) if you want CI to run on IssueOrchestrator's PRs automatically.

## Self-hosting: GitHub App

Run IssueOrchestrator as your own GitHub App on any server. Comments come from your app's name, and its pushes trigger CI as usual.

### 1. Register the GitHub App

Open this link, replace the webhook URL with your server's address, and create the app. It pre-fills the minimal permissions and events:

[**Register IssueOrchestrator as a GitHub App**](https://github.com/settings/apps/new?name=IssueOrchestrator&url=https://github.com/mohofo7/issue-orchestrator&webhook_active=true&webhook_url=https://YOUR-HOST/api/github/webhooks&contents=write&issues=write&pull_requests=write&metadata=read&events[]=issues&events[]=issue_comment&events[]=pull_request_review_comment)

| Permission    | Access         | Why                                                    |
| ------------- | -------------- | ------------------------------------------------------ |
| Contents      | Read and write | Clone the repo and push `issueorchestrator/*` branches |
| Issues        | Read and write | Read issues, post specs and replies                    |
| Pull requests | Read and write | Open draft PRs, reply to review comments               |
| Metadata      | Read           | Required by GitHub                                     |

Events: **Issues**, **Issue comment**, **Pull request review comment**.

Then:

- Set a **webhook secret** (any long random string) and keep it for `GITHUB_WEBHOOK_SECRET`.
- Note the **App ID**, and generate a **private key** (`.pem`).
- Install the app on the repos you want (app settings → Install App).

### 2. Run it

IssueOrchestrator is a plain Node.js server in a Docker image. It needs Node 22 and `git`, and listens on `PORT` (default 3000).

| Variable                                                          | Required | Description                                                            |
| ----------------------------------------------------------------- | -------- | ---------------------------------------------------------------------- |
| `GITHUB_APP_ID`                                                   | yes      | The App ID                                                             |
| `GITHUB_PRIVATE_KEY`                                              | yes      | The PEM text (newlines as `\n` are fine) or a path to the `.pem` file  |
| `GITHUB_WEBHOOK_SECRET`                                           | yes      | The webhook secret                                                     |
| `ISSUEORCHESTRATOR_PROVIDER`                                      | no       | `anthropic` (default) or `openai`                                      |
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY`                            | yes*     | Key for the provider (*not needed for local servers like Ollama)       |
| `ISSUEORCHESTRATOR_BASE_URL`                                      | no       | OpenAI-compatible endpoint, e.g. `https://openrouter.ai/api/v1`        |
| `ISSUEORCHESTRATOR_MODEL`                                         | no*      | Default model (*required for `openai`)                                 |
| `ISSUEORCHESTRATOR_TRACER`                                        | no       | `none` (default) or `langfuse`                                         |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL` | no       | For the Langfuse tracer                                                |
| `ISSUEORCHESTRATOR_PLUGINS`                                       | no       | Comma-separated plugin packages                                        |
| `GITHUB_API_URL`                                                  | no       | For GitHub Enterprise Server, e.g. `https://github.example.com/api/v3` |

See [`.env.example`](.env.example) for the full list.

**Docker, on any server**

```bash
docker run -d -p 3000:3000 --env-file .env --restart unless-stopped ghcr.io/mohofo7/issue-orchestrator:latest
```

Put it behind HTTPS (Caddy, nginx, a cloud load balancer) and point the app's webhook to `https://<your-host>/api/github/webhooks`. `GET /healthz` returns `ok`.

**Fly.io**

```bash
fly launch --copy-config --no-deploy        # uses fly.toml from this repo
fly secrets set GITHUB_APP_ID=... GITHUB_WEBHOOK_SECRET=... ANTHROPIC_API_KEY=... \
  GITHUB_PRIVATE_KEY="$(cat your-app.private-key.pem)"
fly deploy
```

**Railway**

Create a project from this repo (New Project → Deploy from GitHub repo). Railway builds the `Dockerfile` using [`railway.json`](railway.json). Add the variables above, then generate a public domain for the webhook URL.

**From source**

```bash
pnpm install && pnpm build
cp .env.example .env   # fill it in
node --env-file=.env dist/entry/server.js
```

Keep one instance running: builds run in the background after the webhook is answered, so a server that scales to zero can cut them off.

## Configuration

Add `.github/issueorchestrator.yml` to a target repo. Every field is optional and has a safe default:

```yaml
model: claude-sonnet-5-5 # default: the server's model
triggers:
  specLabel: ai:spec
  buildLabel: ai:build
allowedCommands: # exact commands the agent may run; none by default
  - npm ci
  - npm test
  - npm run lint
commandTimeoutSeconds: 300
maxIterations: 25 # hard limits per run
maxTokensPerRun: 1000000
maxCostUsd: 2
ignorePaths: # never read or committed, on top of .env*, *.pem, .git
  - "secrets/**"
prompts:
  spec: Prefer small, incremental changes.
  build: Use the existing test helpers in test/utils.
```

The file is validated with Zod. Unknown keys and out-of-range limits are rejected with an error comment on the issue, so a typo never fails silently. Commands run without a shell, so pipes, `&&` and inline env vars don't work: list each command on its own line.

## Tracing

Set `ISSUEORCHESTRATOR_TRACER=langfuse` with `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` (or the `tracer` and `langfuse-*` inputs in Action mode). Langfuse Cloud and self-hosted Langfuse both work; set `LANGFUSE_BASE_URL` for self-hosted.

Each run is one trace with:

- a span per step (reading the issue, creating the workspace, staging, checks, push...),
- a tool observation per tool call, with its input and result,
- a generation per model call, with tokens, cost and latency,
- errors marked on the span where they happened.

Every IssueOrchestrator comment links to its trace. Traces include prompts and the repository code the agent read, so send them to a Langfuse project you trust with that code. Tokens and API keys are never traced.

## Plugins

Every moving part is a small interface in [`src/plugins/types.ts`](src/plugins/types.ts):

| Extension point | Built in                                                         | Examples of plugins                            |
| --------------- | ---------------------------------------------------------------- | ---------------------------------------------- |
| LLM provider    | `anthropic`, `openai` (+ compatible)                             | Bedrock, Vertex, a local model server          |
| Sandbox         | `local` (temp dir on the host)                                   | Docker with `--network none`, E2B, Firecracker |
| Tracer          | `none`, `langfuse`                                               | OpenTelemetry, Datadog                         |
| Agent tool      | `read_file`, `write_file`, `list_files`, `search`, `run_command` | Code search, docs lookup, MCP servers          |
| Command         | `spec`, `build`, `fix`                                           | `/explain`, `/test`, triage on new issues      |

A plugin is an npm package with a default export:

```ts
import { z } from "zod";
import type { IssueOrchestratorPlugin } from "issueorchestrator";

export default {
  name: "issueorchestrator-plugin-example",
  setup(api) {
    api.addTool({
      name: "word_count",
      description: "Count the words in a file.",
      schema: z.object({ path: z.string() }),
      run: async ({ path }, ctx) => {
        /* use ctx.workspace.dir and safePath() */ return "42";
      },
    });
    // api.addProvider(name, factory), api.addSandbox(name, factory),
    // api.addTracer(name, factory), api.addCommand(command)
  },
} satisfies IssueOrchestratorPlugin;
```

Install the package next to IssueOrchestrator and enable it with `ISSUEORCHESTRATOR_PLUGINS=issueorchestrator-plugin-example` (or the Action's `plugins` input). Choose a plugin's sandbox or tracer with `ISSUEORCHESTRATOR_SANDBOX` or `ISSUEORCHESTRATOR_TRACER`. A plugin that registers a name that already exists replaces the built-in.

Plugins load only from the operator's settings, never from a target repo's config, so a pull request can't make IssueOrchestrator run new code.

## Architecture

```mermaid
flowchart LR
  subgraph Entry points
    S[Webhook server<br/>signature check]
    A[GitHub Action<br/>workflow event]
  end
  S --> E[toIssueOrchestratorEvent]
  A --> E
  E --> O[Orchestrator<br/>repo config, write-access check,<br/>trace, error comments]
  O --> C{Command}
  C -->|ai:spec| SP[Spec]
  C -->|/approve, ai:build| B[Build]
  C -->|/fix| F[Fix]
  B --> SE[Agent session]
  F --> SE
  SE --> SB[Sandbox workspace]
  SE --> L[Agent loop<br/>iteration, token, cost limits]
  L <--> M[LLM provider]
  L <--> T[Tools]
  T --> SB
  SE --> G[Stage, check, commit, push]
  SP --> GH[(GitHub API)]
  G --> GH
  O -.-> TR[Tracer: Langfuse]
```

```
src/
  entry/          server.ts (any host), action.ts (GitHub Action)
  server.ts       HTTP server + webhook routing
  core/           events, orchestrator, agent session, git, repo context, comments
  commands/       spec, build, fix
  agent/          the agent loop and its tools
  llm/            anthropic, openai, pricing
  sandbox/        local sandbox and process runner
  tracing/        none, langfuse
  config/         operator config (env) and repo config (Zod)
  plugins/        extension interfaces and the registry
```

## Design decisions and tradeoffs

- **One core, two entry points.** The server and the Action turn GitHub payloads into the same small event type and call the same orchestrator. Every feature works in both, and the core never sees a raw webhook payload.
- **Plain Octokit, not Probot.** `@octokit/app` and `@octokit/webhooks` do signature checks and installation auth with less code and fewer dependencies. Probot's extras (its own server, logging, config loading) weren't needed.
- **Our own agent loop.** It's about 100 lines and provider-neutral, so the same loop drives Claude and OpenAI-compatible models, enforces hard limits after every call, and traces each step. A framework would hide exactly the parts that matter here.
- **Full-file writes, not diffs.** `write_file` takes the whole new content. It costs more tokens than patch-style edits, but models rarely get it wrong and there's no patch format to fail on.
- **Exact-match command allowlist with no shell.** Less flexible than shell scripts, but there's nothing to inject into. If a repo needs a pipeline, it can add a script to `package.json` and allow that.
- **Plain push, never force.** A second `/approve` refuses if the branch exists, and `/fix` adds commits on top. Nobody's work on an IssueOrchestrator branch is ever overwritten.
- **Spec as a checkpoint.** Building starts from the spec a human approved, so expensive agent runs only happen after a cheap review step. Only specs posted by a bot count, so a planted comment can't steer the build.
- **Local sandbox by default.** A temp clone on the host needs no setup and works in the Action, where the runner is already a throwaway VM. On a shared server it's weaker isolation, which is why the sandbox is a plugin point.
- **Cost estimates are approximate.** Costs come from a small built-in price table. Unknown models (most OpenAI-compatible ones) show tokens but no cost, and the cost limit can't apply to them, though the token limit still does.
- **No database (yet).** All state lives on GitHub: labels, comments, branches and PRs. That keeps self-hosting to one container. The dashboard planned next adds an optional database for server mode.

## Security

- **Who can trigger it:** only users with write or admin permission. Bots are ignored, which also prevents loops.
- **Webhooks:** every delivery's HMAC signature is checked before anything runs.
- **Permissions:** contents, issues and pull requests (write) and metadata (read). Nothing else.
- **Branches:** only pushes to `issueorchestrator/<n>`, never the default branch, never force-pushes, and only opens draft PRs.
- **Limits:** every run has hard limits on iterations, tokens and cost, and every command has a timeout that kills its whole process group.
- **File access:** the agent's tools can't leave the checkout (`..`, absolute paths and symlinks out are rejected) and can't read or write `.git`, `.env*`, `*.pem`, `*.key` or your `ignorePaths`. Those files are also never committed, even if a command creates them.
- **Secrets:** API keys and tokens never go into prompts, comments, traces or logs. Commands run with a clean environment that holds none of IssueOrchestrator's secrets. The git token is passed per command and never written into the checkout.
- **Prompt injection:** issue text, comments and code are marked as data in the prompts. The real protection is the design above: even a fully steered agent can only edit files in its checkout, run allowlisted commands, and propose a draft PR that a human reviews.
- **Known limit:** the built-in `local` sandbox runs allowlisted commands on the host with network access. For repos where untrusted people can change the test scripts, run IssueOrchestrator in Action mode (a throwaway VM) or use a container sandbox plugin with networking off.

Found a vulnerability? Please open a private security advisory on this repo rather than a public issue.

## Development

```bash
pnpm install
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm format
```

The tests include an integration test that runs the real Octokit and Anthropic SDKs against a fake API server, and end-to-end build and fix flows against a real local git remote. No network or API keys are needed.

Releases are cut from the Actions tab (**Release** workflow, enter a version). It publishes the bundled Action under `vX.Y.Z` and `vX`, and the Docker image to `ghcr.io/mohofo7/issue-orchestrator`.

## License

[MIT](LICENSE)
