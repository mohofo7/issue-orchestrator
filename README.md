# IssueOrchestrator

**An open-source AI coding teammate for GitHub.** Label an issue and IssueOrchestrator writes a spec. Approve it and IssueOrchestrator opens a draft PR. Ask for changes with `/fix`, or for a code review with `/review`. Every run is traced, with tokens and cost.

[![CI](https://github.com/mohofo7/issue-orchestrator/actions/workflows/ci.yml/badge.svg)](https://github.com/mohofo7/issue-orchestrator/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

![IssueOrchestrator demo: a labeled issue gets a spec, /approve opens a draft PR, and a /fix review comment updates the branch](docs/demo.gif)

**See it in action:** [issue-orchestrator-demo](https://github.com/mohofo7/issue-orchestrator-demo) is a small JS library that uses the Action. Follow [issue #6](https://github.com/mohofo7/issue-orchestrator-demo/issues/6) from spec to [draft PR #7](https://github.com/mohofo7/issue-orchestrator-demo/pull/7) and its `/fix` review thread.

- **Spec first.** Add the `ai:spec` label and IssueOrchestrator comments with a goal, approach, files to change, acceptance criteria and risks. Comment `/revise` with your feedback until the spec is right.
- **Split big issues.** Comment `/split` to get a proposal for smaller parts. `/approve all` builds them one after the other into one draft PR, or `/approve` creates them as linked sub-issues.
- **Draft PRs, never pushes to main.** `/approve` makes it implement the spec in an isolated checkout, run your tests, and open a **draft** PR.
- **Review loop.** Start a review comment with `/fix` and it pushes a new commit and replies in the thread. Reply `/fix` to a review finding to fix that one, or comment `/fix all`.
- **Code review.** Comment `/review` on any pull request, or turn on `autoReview` to get a review with inline comments on every new one.
- **Observable.** Each run is a [Langfuse](https://langfuse.com) trace: every step, tool call and model call, with tokens, cost, latency and errors.
- **Your models.** Claude (default `claude-sonnet-5-5`), OpenAI, or any OpenAI-compatible server (OpenRouter, Ollama, vLLM...). Each step can use a different one.
- **No server needed.** It runs as a GitHub Action in your repo. If you prefer, you can [host it yourself](#self-hosting-optional).
- **Settings per step.** Use a small model for specs and a strong one for builds, each with its own effort, thinking, limits, instructions, skills, MCP servers and tools.
- **Pluggable.** Swap the model provider, sandbox, tracer, agent tools or commands with small plugins.

## Contents

- [How it works](#how-it-works)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [The agent's environment](#the-agents-environment)
- [Skills](#skills)
- [MCP servers](#mcp-servers)
- [Tracing](#tracing)
- [Self-hosting (optional)](#self-hosting-optional)
- [Plugins](#plugins)
- [Autofix with LangGraph](#autofix-with-langgraph)
- [Architecture](#architecture)
- [Design decisions and tradeoffs](#design-decisions-and-tradeoffs)
- [Security](#security)
- [Development](#development)

## How it works

| You do                                                                                        | IssueOrchestrator does                                                                                                                                                |
| --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Add the `ai:spec` label to an issue                                                           | Reads the issue and the relevant files, then comments with a spec                                                                                                     |
| Comment `/revise ...` on an issue with a spec                                                 | Reacts 👀 and posts an updated spec that follows your feedback. `/approve` builds the latest one                                                                      |
| Comment `/split` on an issue                                                                  | Comments with a proposed list of smaller issues, each the size of one PR. Text after `/split` tells it how to divide the work, or what to change in the last proposal |
| Comment `/approve all` on a proposed split                                                    | Builds every part in order on one branch, with a commit for each, then opens one draft PR                                                                             |
| Comment `/approve` on a proposed split                                                        | Creates the parts as sub-issues instead, for you to start one by one                                                                                                  |
| Comment `/approve` (or add `ai:build`)                                                        | Clones the repo into a temp workspace, implements the spec with an agent, runs your allowed commands, pushes `issueorchestrator/<issue>` and opens a draft PR         |
| Start a review comment with `/fix ...` on a PR it opened                                      | Reacts 👀, updates the same branch with a new commit, and replies with what changed                                                                                   |
| Reply `/fix` to a review comment on such a PR                                                 | The same, for the problem that comment describes. You can add details after `/fix`                                                                                    |
| Comment `/fix all` on such a PR                                                               | Fixes every finding from its own reviews whose thread isn't resolved, in one commit, and says what it did about each                                                  |
| Comment `/review` on any open PR                                                              | Reads the change and the code around it, then posts a review with inline comments. Text after `/review` tells it what to focus on                                     |
| Open a PR, with [`autoReview`](#automatic-reviews) on                                         | The same review, without asking                                                                                                                                       |
| Comment `/autofix` on a PR it opened, with [the LangGraph plugin](#autofix-with-langgraph) on | Reviews, fixes and reviews again until the review is clean                                                                                                            |

Only people with write access to the repo can trigger it. Every comment ends with the model, tokens, cost, duration and a trace link.

### Splitting a big issue

`/split` only proposes, so nothing happens until you comment on the proposal. Before that, you can edit the comment on GitHub, for example to reword a part or remove one, or ask for changes with `/split keep the database work in one part`. If the issue already has a spec, the split is based on it. Then pick one of two ways:

|              | `/approve all`                          | `/approve`                                 |
| ------------ | --------------------------------------- | ------------------------------------------ |
| What you do  | Nothing until the PR is ready to review | Start, review and merge each part          |
| What you get | One draft PR, with a commit per part    | A linked sub-issue and its own PR per part |
| Good for     | Work you want to review once            | Work you want to steer or ship in steps    |

You can also start with `/approve` and comment `/approve all` on the parent issue later. It skips the sub-issues that are closed by then, and its PR closes the rest.

**With `/approve all`**, each part is a build of its own, with the full limits of the `build` step: at the default `maxCostUsd` of 2, a split into five parts can cost up to $10. A part that hits a limit or fails stops the run, because the next ones need it. Every finished part is already pushed, so comment `/approve all` again to continue from there. With the Action, raise `timeout-minutes` in the workflow file, for example to 120. If the job still times out, GitHub stops it without a comment, and `/approve all` continues it too.

**With `/approve`**, the sub-issues get no spec by themselves, because a spec written before the earlier ones are merged would describe code that is about to change. Work through them in order: add `ai:spec` to one, build it, merge it, then go to the next.

Both act on the latest proposal. If that is a spec, `/approve` builds it. To build the whole issue in a single agent run, add the `ai:build` label. `/revise` is only for specs, so after a split it points you to `/split`. To go back to one spec, remove the `ai:spec` label and add it again.

## Quick start

IssueOrchestrator is a GitHub Action: GitHub runs it on its own machines, so you have no server to set up. Do these steps in each repo where you want it. It uses that repo's Actions minutes and your own model API key. The rest of this README calls this Action mode.

1. **Add your API key.** Save it as a repository secret named `ANTHROPIC_API_KEY` (Settings → Secrets and variables → Actions). To use OpenAI or another provider, see [Workflow options](#workflow-options).
2. **Let Actions open pull requests.** Go to Settings → Actions → General → Workflow permissions and tick **Allow GitHub Actions to create and approve pull requests**. Without it, builds push their branch but can't open the draft PR.
3. **Add the workflow file.** Save this as `.github/workflows/issueorchestrator.yml` on your default branch:

   ```yaml
   name: IssueOrchestrator
   on: # when GitHub runs it
     issues:
       types: [labeled]
     issue_comment:
       types: [created]
     pull_request_review_comment:
       types: [created]
   permissions: # what it may change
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
   ```

4. **Try it.** Create the labels `ai:spec` and `ai:build`, then add `ai:spec` to an issue. The spec arrives as a comment.
5. **Let it run your tests (optional).** The agent can't run any commands until you allow them. Save this as `.orchestrator/config.yml` on your default branch, with your own commands:

   ```yaml
   allowedCommands:
     - npm ci
     - npm test
   ```

The [Marketplace page](https://github.com/marketplace/actions/issueorchestrator) is only a place to find the Action. There is nothing to install there: the `uses:` line in the workflow file is what brings it into your repo.

### The two files

| File                                      | Needed | What it does                                                                                                                                          |
| ----------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `.github/workflows/issueorchestrator.yml` | Yes    | Turns IssueOrchestrator on. It tells GitHub when to run it, what it may change and which API key to use.                                              |
| `.orchestrator/config.yml`                | No     | Changes how it behaves: models, limits, allowed commands, instructions and more. Without it, the defaults apply. See [Configuration](#configuration). |

### Workflow options

Most settings belong in `config.yml`. API keys, server addresses, tracing and the default provider and model go in the workflow file, under `with:`:

```yaml
with:
  api-key: ${{ secrets.ANTHROPIC_API_KEY }}
  # openai-api-key: ${{ secrets.OPENAI_API_KEY }} # to use both providers; see "Settings per step"
  # provider: openai            # or any OpenAI-compatible server:
  # base-url: https://openrouter.ai/api/v1
  # model: some/model
  # mcp-credentials: |          # see "MCP servers" below
  #   https://mcp.example.com Authorization: Bearer ${{ secrets.MCP_TOKEN }}
  #   npx -y tickets-mcp@1.2.3 TICKETS_API_KEY=${{ secrets.TICKETS_API_KEY }}
  # command-env: JAVA_HOME,DATABASE_URL # see "The agent's environment" below
  # sandbox: docker             # see "Docker sandbox" below
  # sandbox-image: python:3.13
  # plugins: langgraph          # adds /autofix; see "Autofix with LangGraph" below
  # tracer: langfuse
  # langfuse-public-key: ${{ secrets.LANGFUSE_PUBLIC_KEY }}
  # langfuse-secret-key: ${{ secrets.LANGFUSE_SECRET_KEY }}
```

[`action.yml`](action.yml) lists every option.

### Your CI on its pull requests

With the Action, comments and PRs come from `github-actions[bot]`. GitHub doesn't start other workflows for pushes made this way, so your CI won't run on the draft PR until someone pushes to it. If you need CI to start by itself, [host IssueOrchestrator yourself](#self-hosting-optional).

## Configuration

A repo keeps all its settings in one optional folder, `.orchestrator`. Without it, IssueOrchestrator runs on the defaults, which allow the agent no commands.

```
.orchestrator/
  config.yml               models, triggers, limits, commands, prompts, MCP servers
  skills/<name>/SKILL.md   instructions the agent loads when it needs them
```

Every field in `config.yml` is optional and has a safe default:

```yaml
provider: anthropic # or openai; default: the server's or workflow's provider
model: claude-sonnet-5-5 # default: the server's model
effort: medium # low, medium, high, xhigh or max; default: the model's own
thinking: on # on or off; default: the model's own
maxOutputTokens: 16000 # per response, thinking included
cache: 5m # 5m, 1h or off
triggers:
  specLabel: ai:spec
  buildLabel: ai:build
  autoReview: false # true reviews every new pull request
setupCommands: # run before the agent starts; the agent can't run them
  - npm ci
allowedCommands: # exact commands the agent may run; none by default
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
  split: Keep database changes in their own issue.
  build: Use the existing test helpers in test/utils.
  fix: Change only what the reviewer asked for. # default: the build instructions
  review: Check that new endpoints have an auth test.
mcpServers: # extra tools, Action mode only; none by default
  docs:
    url: https://mcp.example.com/mcp
    tools: [search_docs]
steps: # settings for one step; see below
  spec:
    provider: openai # needs its own model and an OpenAI key; see below
    model: gpt-6-luna
    effort: low
  build:
    model: claude-opus-5-5
    effort: high
    maxCostUsd: 5
  fix:
    maxIterations: 10
    mcpServers: []
  review:
    maxCostUsd: 0.5
    skills: [security]
    tools: [read_file, search]
```

The folder is always read from the default branch, so a pull request can't change the settings of its own run. The agent can't read or change it either, so it can't loosen its own limits.

Up to version 0.3, the config was `.github/issueorchestrator.yml`. If a repo still has that file and no `config.yml`, IssueOrchestrator stops and asks you to move it.

The file is validated with Zod. Unknown keys and out-of-range limits are rejected with an error comment on the issue, so a typo never fails silently. Commands run without a shell, so pipes, `&&` and inline env vars don't work: list each command on its own line.

### Model settings

- **`effort`** sets how much work the model puts into each response. It is the main control over quality against cost, because higher effort uses more tokens.
- **`thinking`** turns the model's reasoning on or off. Some models, such as Claude Opus 5.5 and 5.6, always think and reject `off`: lower `effort` there instead. Others reject `off` together with `xhigh` or `max`.
- **`maxOutputTokens`** (1,000 to 128,000) limits one response. Raise it if the agent writes large files or you raise `effort`.
- **`cache`** lets Claude reuse the prompt between the calls of a run, which makes long builds much cheaper. `5m` suits most runs. Choose `1h` only if single commands take longer than five minutes, because writing to that cache costs more.

If a model doesn't accept a setting, the run stops with the provider's error in a comment. With OpenAI, `effort` and `thinking: off` become `reasoning_effort`, and `cache` has no effect because OpenAI caches prompts by itself.

### Settings per step

The top-level settings apply to every step. Anything under `steps.spec`, `steps.split`, `steps.build`, `steps.fix` or `steps.review` replaces the setting of the same name in that step only. Lists are replaced too, not merged, so repeat any shared `ignorePaths` the step still needs.

| Setting                                                                     | `spec` | `split` | `build` | `fix` | `review`  |
| --------------------------------------------------------------------------- | ------ | ------- | ------- | ----- | --------- |
| `provider`, `model`, `effort`, `thinking`, `maxOutputTokens`, `ignorePaths` | yes    | yes     | yes     | yes   | yes       |
| `cache`, `maxIterations`, `maxTokensPerRun`, `maxCostUsd`                   | yes    | yes     | yes     | yes   | yes       |
| `setupCommands`, `allowedCommands`, `commandTimeoutSeconds`                 |        |         | yes     | yes   |           |
| `skills`: names of the skills the step may load                             | all    | all     | all     | all   | all       |
| `mcpServers`: names of servers from the top-level `mcpServers`              | all    | all     | all     | all   | none      |
| `tools`: names of the tools the step may use                                | none   | none    | all     | all   | read-only |

The last three rows show what a step gets when you don't set them. Use `[]` for none. Instructions per step go under `prompts`.

- **`tools`** picks from `read_file`, `list_files`, `search`, `write_file`, `run_command` and any plugin tools. It can only narrow a step: spec, split and review accept just the first three, which are read-only. Skills and MCP tools have their own settings, and a review can always add comments.
- **Spec and split** get the files that look relevant in their prompt, so by default they need no tools to read the repo. A spec is a single model call, and a split is usually two. List tools to let them explore the repo, which gives them more to work with but costs more. Skills and MCP servers can also add calls.
- **Review** uses MCP servers only if you list them under `steps.review`, because it reads pull requests from anyone and those tools can send data out.
- **Build and fix** need `write_file` to change anything. Without `run_command`, your `allowedCommands` still run once as checks after the agent finishes.

A step that sets `provider` must set `model` too. The file only names a provider. Its key comes from the workflow or the server:

| Provider    | GitHub Action input | Server variable     |
| ----------- | ------------------- | ------------------- |
| `anthropic` | `anthropic-api-key` | `ANTHROPIC_API_KEY` |
| `openai`    | `openai-api-key`    | `OPENAI_API_KEY`    |

The default provider can use `api-key` instead. A custom `base-url` applies only to the default provider, so no other key is ever sent there. On a server, a repo can use any provider you set a key for.

### Automatic reviews

Set `autoReview: true` under `triggers` in `config.yml` to review every new pull request once, when it opens, drafts included. With the Action, also add this trigger under `on:` in the workflow file:

```yaml
pull_request:
  types: [opened]
```

Comment `/review` to get another review after new commits.

On a pull request that IssueOrchestrator opened, `/fix all` works through the inline findings. Resolve the thread of any finding you don't want fixed first. IssueOrchestrator never resolves threads itself, so you can check each fix. Problems that a review mentions only in its summary aren't included: ask for those with `/fix ...`.

Two kinds of pull request are left out, because they would let people without write access spend your model budget: those from forks, and those opened by bots such as Dependabot. Comment `/review` on them instead. Draft PRs that IssueOrchestrator opens are reviewed.

A review is always a plain comment: it never approves, requests changes or blocks a merge.

## The agent's environment

The agent runs your `allowedCommands` on the machine the workflow runs on, so you choose the system and the tools in the workflow file. Anything installed before the IssueOrchestrator step is there for the agent:

```yaml
jobs:
  issueorchestrator:
    runs-on: ubuntu-latest # or macos-latest, or your own runner
    # container: python:3.13 # optional: a Docker image to run in, on Linux; it needs git
    timeout-minutes: 30
    steps:
      - uses: actions/setup-python@v5
        with:
          python-version: "3.13"
      - run: sudo apt-get update && sudo apt-get install -y ffmpeg
      - uses: mohofo7/issue-orchestrator@v0
        with:
          api-key: ${{ secrets.ANTHROPIC_API_KEY }}
          command-env: DATABASE_URL
        env:
          DATABASE_URL: ${{ secrets.TEST_DATABASE_URL }}
```

- **Project dependencies** belong in `setupCommands`, such as `npm ci`. They run in order in the agent's fresh clone before it starts, and if one fails the run stops with its output in a comment. Installing them in a workflow step has no effect on the clone. Changes they make to files in the repo are committed, so prefer `npm ci` to `npm install`.
- **On Windows runners**, `npm`, `pnpm` and other commands that are scripts don't start, because commands run without a shell. Programs such as `node` and `git` do. Use Linux or macOS if you can.

### Environment variables

Commands start with a clean environment: `PATH`, an empty `HOME`, and a few fixed variables such as `CI=true`. To let them see more, list the names in `command-env`, separated by commas. The values come from `env:`, as above, or from an earlier step: `actions/setup-java`, for example, sets `JAVA_HOME`.

- **Tools that keep files in your home folder** need the variable that points there. For Rust on GitHub's Ubuntu runners, pass `RUSTUP_HOME` with the value `/home/runner/.rustup`.
- **The agent can read these values** by running a command that prints them, and command output goes into pull requests and traces. Pass only what the commands need, and use test credentials, never production ones.
- **IssueOrchestrator's own keys can't be passed.** Names that start with `GITHUB_`, `ACTIONS_`, `INPUT_`, `ISSUEORCHESTRATOR_` or `LANGFUSE_` are refused, and so are `ANTHROPIC_API_KEY` and `OPENAI_API_KEY`.

A name that is refused, isn't set or is empty stops the run with an error in the workflow log. `config.yml` can't list variables, so a settings change can't add one.

If you host IssueOrchestrator yourself, see [Add tools for the agent](#3-add-tools-for-the-agent-optional).

### Docker sandbox

By default, commands run directly on the runner or server, with its network. With the Docker sandbox, each run gets its own container instead, and the network is cut before the agent starts. Code that the agent writes, or a malicious test, then can't send your code anywhere or reach the machine.

```yaml
- uses: mohofo7/issue-orchestrator@v0
  with:
    api-key: ${{ secrets.ANTHROPIC_API_KEY }}
    sandbox: docker
    sandbox-image: python:3.13 # default: node:22
```

- **Install dependencies in `setupCommands`.** Only those have network access. They run before the agent starts, so nothing it writes in that run can use it. `npm ci` in `allowedCommands` fails, because the network is off by then.
- **The image brings the tools.** Tools you install in workflow steps aren't in the container, so choose an image that has them, or build your own. It needs `tail`, which almost every image has.
- **What setup installs stays for the whole run**, also outside the repo folder. Programs left running don't: everything stops when its command ends.
- **Commands run without root**, as the same user as IssueOrchestrator, with `HOME` set to `/tmp`. `pip install` works, `apt-get install` doesn't.
- **`.git` is read-only**, so a command can't add a Git hook that later runs outside the container. Setup commands that install hooks, such as Husky's, may fail: turn them off there.
- **Services on the machine**, such as a test database, can't be reached. Use the default sandbox if your tests need one.
- **It needs Linux and Docker**, which `ubuntu-latest` has. Use `sandbox-image` instead of the job's `container:`, because the two don't work together. Rootless Docker isn't supported.

It covers the commands in `config.yml`. IssueOrchestrator itself, its file tools and stdio MCP servers still run on the machine. To use it on your own server, see [Turn on the Docker sandbox](#4-turn-on-the-docker-sandbox-optional).

## Skills

A skill is a set of instructions the agent loads only when the work calls for it, such as how to write a migration in your project. Add one as `.orchestrator/skills/<name>/SKILL.md` on the default branch:

```markdown
---
name: migrations
description: When a change needs a database migration.
---

Create the file with `npm run migrate:new`. Never edit a migration that is already merged.
```

In every step, the agent sees each skill's name and description, and calls `load_skill` to read the rest. The file format is [Agent Skills](https://agentskills.io), so you can copy in skills written for other agents. Only `SKILL.md` is read, so put scripts or templates it needs elsewhere in the repo.

## MCP servers

In Action mode, the agent can call tools on [MCP](https://modelcontextprotocol.io) servers while it writes specs, splits issues, builds and fixes, and in reviews if you [turn them on there](#settings-per-step). List each server under `mcpServers` with the exact tools the agent may call:

```yaml
mcpServers:
  docs: # a remote server: its HTTPS address
    url: https://mcp.example.com/mcp
    tools: [search_docs]
  tickets: # a stdio server: the command that starts it
    command: npx
    args: [-y, "tickets-mcp@1.2.3"]
    tools: [get_ticket]
```

If a server needs a credential, save it as an Actions secret and pass it in the workflow, one per line. A remote server gets a header, and a stdio server gets an environment variable:

```yaml
mcp-credentials: |
  https://mcp.example.com Authorization: Bearer ${{ secrets.MCP_TOKEN }}
  npx -y tickets-mcp@1.2.3 TICKETS_API_KEY=${{ secrets.TICKETS_API_KEY }}
```

Each credential goes only to the address or the exact command on its line. Changing `mcpServers` in `config.yml` can't give it to anything else, so update the line too when you change a stdio server's version.

The agent can pass anything it has read in your repo to these tools, so add only servers you trust and prefer read-only tools.

### Stdio servers

The Action starts a stdio server on the runner before the agent begins, and stops it afterwards. `npx`, `uvx` and `docker run -i` download the server first, so there is nothing to install yourself, but the runner needs the program: add `actions/setup-node` for `npx`, or `astral-sh/setup-uv` for `uvx`. If the server doesn't start within three minutes, the run stops with a comment and the server's output is in the workflow log.

- **Pin a version**, as above. Otherwise a new release of the package runs with your credential.
- **It doesn't see the checkout.** It starts in an empty folder, because a pull request could add files that change what the command runs.
- **It isn't given the app's keys or the GitHub token**, only a clean environment and its own credentials. But it is a program on the same machine, and a malicious one could still find them. Run servers you don't fully trust with `docker`.

Self-hosted servers don't use `mcpServers` at all, because a shared server shouldn't start programs or reach addresses that a repo picks. Use a plugin tool there.

## Tracing

Set `ISSUEORCHESTRATOR_TRACER=langfuse` with `LANGFUSE_PUBLIC_KEY` and `LANGFUSE_SECRET_KEY` (or the `tracer` and `langfuse-*` inputs in Action mode). Langfuse Cloud and self-hosted Langfuse both work; set `LANGFUSE_BASE_URL` for self-hosted.

Each run is one trace with:

- a span per step (reading the issue, creating the workspace, staging, checks, push...),
- a tool observation per tool call, with its input and result,
- a generation per model call, with tokens, cost and latency,
- errors marked on the span where they happened.

Every IssueOrchestrator comment links to its trace. Traces include prompts and the repository code the agent read, so send them to a Langfuse project you trust with that code. Tokens and API keys are never traced.

## Self-hosting (optional)

**If you use the Action, skip this section.** Self-hosting is the other way to run IssueOrchestrator: on your own server, connected to GitHub through a GitHub App that you register. You then install that app on each repo instead of adding a workflow file.

It's worth the extra work if you want:

- one setup and one API key for many repos,
- your CI to start by itself on IssueOrchestrator's pull requests,
- comments to come from your own app's name.

In return, you keep a server running, and [MCP servers](#mcp-servers) aren't available. The `.orchestrator` folder otherwise works the same. Use only one of the two ways in a repo, or every request runs twice.

### 1. Register the GitHub App

Open this link, replace the webhook URL with your server's address, and create the app. It pre-fills the minimal permissions and events:

[**Register IssueOrchestrator as a GitHub App**](https://github.com/settings/apps/new?name=IssueOrchestrator&url=https://github.com/mohofo7/issue-orchestrator&webhook_active=true&webhook_url=https://YOUR-HOST/api/github/webhooks&contents=write&issues=write&pull_requests=write&metadata=read&events[]=issues&events[]=issue_comment&events[]=pull_request_review_comment&events[]=pull_request)

| Permission    | Access         | Why                                                    |
| ------------- | -------------- | ------------------------------------------------------ |
| Contents      | Read and write | Clone the repo and push `issueorchestrator/*` branches |
| Issues        | Read and write | Read issues, post specs and replies, create sub-issues |
| Pull requests | Read and write | Open draft PRs, post reviews, reply to review comments |
| Metadata      | Read           | Required by GitHub                                     |

Events: **Issues**, **Issue comment**, **Pull request review comment**, **Pull request** (for automatic reviews).

Then:

- Set a **webhook secret** (any long random string) and keep it for `GITHUB_WEBHOOK_SECRET`.
- Note the **App ID**, and generate a **private key** (`.pem`).
- Install the app on the repos you want (app settings → Install App).

### 2. Run it

IssueOrchestrator is a plain Node.js server in a Docker image. It needs Node 22 and `git`, and listens on `PORT` (default 3000).

| Variable                                                          | Required | Description                                                                                       |
| ----------------------------------------------------------------- | -------- | ------------------------------------------------------------------------------------------------- |
| `GITHUB_APP_ID`                                                   | yes      | The App ID                                                                                        |
| `GITHUB_PRIVATE_KEY`                                              | yes      | The PEM text (newlines as `\n` are fine) or a path to the `.pem` file                             |
| `GITHUB_WEBHOOK_SECRET`                                           | yes      | The webhook secret                                                                                |
| `ISSUEORCHESTRATOR_PROVIDER`                                      | no       | `anthropic` (default) or `openai`                                                                 |
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY`                            | yes*     | Key for the provider (*not needed for local servers like Ollama)                                  |
| `ISSUEORCHESTRATOR_BASE_URL`                                      | no       | OpenAI-compatible endpoint, e.g. `https://openrouter.ai/api/v1`; used only by the provider above  |
| `ISSUEORCHESTRATOR_MODEL`                                         | no*      | Default model (*required for `openai`)                                                            |
| `ISSUEORCHESTRATOR_TRACER`                                        | no       | `none` (default) or `langfuse`                                                                    |
| `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `LANGFUSE_BASE_URL` | no       | For the Langfuse tracer                                                                           |
| `ISSUEORCHESTRATOR_PLUGINS`                                       | no       | Comma-separated plugin packages, or `langgraph` for [`/autofix`](#autofix-with-langgraph)         |
| `ISSUEORCHESTRATOR_SANDBOX`                                       | no       | `local` (default), [`docker`](#docker-sandbox), or one from a plugin                              |
| `ISSUEORCHESTRATOR_SANDBOX_IMAGE`                                 | no       | Image for the `docker` sandbox (default `node:22`)                                                |
| `ISSUEORCHESTRATOR_COMMAND_ENV`                                   | no       | Names of variables the agent's commands may see; see [below](#3-add-tools-for-the-agent-optional) |
| `GITHUB_API_URL`                                                  | no       | For GitHub Enterprise Server, e.g. `https://github.example.com/api/v3`                            |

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

### 3. Add tools for the agent (optional)

The image has only Node and `git`. If your repos' `allowedCommands` need more, build your own image on top of it and run that one:

```dockerfile
FROM ghcr.io/mohofo7/issue-orchestrator:latest
USER root
RUN apt-get update && apt-get install -y --no-install-recommends python3 && rm -rf /var/lib/apt/lists/*
USER node
```

To pass [environment variables](#environment-variables) to the commands, set them on the server and list their names in `ISSUEORCHESTRATOR_COMMAND_ENV`. The same tools and variables are there for every repo that uses the server. If repos need different systems, use a [sandbox plugin](#plugins).

### 4. Turn on the Docker sandbox (optional)

The [Docker sandbox](#docker-sandbox) keeps the commands of different repos away from each other and from your server. It works on any Linux server where you control Docker, but not on Fly.io or Railway. If you run from source, set `ISSUEORCHESTRATOR_SANDBOX=docker` and make sure the server's user can run `docker`.

If you run the Docker image, IssueOrchestrator starts the containers next to its own. It needs the host's Docker socket, and a folder that has the same path on both sides:

```bash
sudo install -d -o 1000 /var/lib/issueorchestrator
docker run -d -p 3000:3000 --env-file .env --restart unless-stopped \
  -v /var/run/docker.sock:/var/run/docker.sock \
  --group-add "$(stat -c %g /var/run/docker.sock)" \
  -v /var/lib/issueorchestrator:/var/lib/issueorchestrator \
  -e TMPDIR=/var/lib/issueorchestrator \
  -e ISSUEORCHESTRATOR_SANDBOX=docker \
  ghcr.io/mohofo7/issue-orchestrator:latest
```

Anyone who controls the Docker socket controls the host, so IssueOrchestrator itself becomes more sensitive. The agent's containers never get the socket.

Every repo uses the image in `ISSUEORCHESTRATOR_SANDBOX_IMAGE`. Docker doesn't update an image it already has, so run `docker pull` when you want a newer one.

## Plugins

Every moving part is a small interface in [`src/plugins/types.ts`](src/plugins/types.ts):

| Extension point | Built in                                                                       | Examples of plugins                       |
| --------------- | ------------------------------------------------------------------------------ | ----------------------------------------- |
| LLM provider    | `anthropic`, `openai` (+ compatible)                                           | Bedrock, Vertex, a local model server     |
| Sandbox         | `local` (temp dir on the host), `docker`                                       | E2B, Firecracker                          |
| Tracer          | `none`, `langfuse`                                                             | OpenTelemetry, Datadog                    |
| Agent tool      | `read_file`, `write_file`, `list_files`, `search`, `run_command`, `load_skill` | Code search, docs lookup                  |
| Command         | `spec`, `split`, `build`, `fix`, `review`                                      | `/explain`, `/test`, triage on new issues |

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

## Autofix with LangGraph

This optional plugin ships with IssueOrchestrator and is off by default. It adds `/autofix`, for pull requests that IssueOrchestrator opened: review the code, fix the findings, and review again until the review is clean. The loop is a [LangGraph](https://docs.langchain.com/oss/javascript/langgraph/overview) graph:

```mermaid
flowchart LR
  S((start)) --> R[review]
  R -->|has findings| F[fix]
  F -->|pushed a commit| R
  R -->|clean, or a limit| E((end))
  F -->|changed nothing, or a limit| E
```

Turn it on with `plugins: langgraph` in the workflow file, or `ISSUEORCHESTRATOR_PLUGINS=langgraph` on a server. Then comment `/autofix` on the pull request.

- **What you get:** a normal review with inline comments for each round, a commit for each fix, and one comment at the end that says why it stopped and what each round did.
- **When it stops:** the review has no findings, a fix changes no files, a review hits a limit, three rounds of fixes are done, or the loop's budget is spent.
- **Budget:** the shared `maxCostUsd` and `maxTokensPerRun` cover the whole loop. Each review and fix also keeps the limits, model and other settings of its own [step](#settings-per-step).
- **Time:** a loop can take longer than one fix. With the Action, raise `timeout-minutes` in the workflow file if it gets cut off. Finished fixes are already pushed.

The code is one file: [`src/plugins/langgraph.ts`](src/plugins/langgraph.ts).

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
  C -->|/revise, ai:spec| SP[Spec]
  C -->|/split| SL[Split]
  C -->|/approve, ai:build| B[Build<br/>one issue, or each part of a split]
  C -->|/fix| F[Fix]
  C -->|/review, new PR| R[Review]
  C -.->|/autofix, optional| AF[LangGraph loop]
  AF -.-> R
  AF -.-> F
  B --> SE[Agent session]
  SP --> L
  SL --> L
  F --> SE
  SE --> SB[Sandbox workspace]
  R --> SB
  R -->|read-only| L
  R --> GH
  SE --> L[Agent loop<br/>iteration, token, cost limits]
  L <--> M[LLM provider]
  L <--> T[Tools]
  T --> SB
  T -->|Action mode| MCP[MCP servers]
  SE --> G[Stage, check, commit, push]
  SP --> GH[(GitHub API)]
  SL --> GH
  G --> GH
  O -.-> TR[Tracer: Langfuse]
  CF[.orchestrator<br/>config and skills] --> O
```

```
src/
  entry/          server.ts (any host), action.ts (GitHub Action)
  server.ts       HTTP server + webhook routing
  core/           events, orchestrator, agent session, git, repo context, comments
  commands/       spec, split, build, fix, review
  agent/          the agent loop, its tools, skills and MCP
  llm/            anthropic, openai, pricing
  sandbox/        local and Docker sandboxes, process runner
  tracing/        none, langfuse
  config/         operator config (env) and repo config (Zod), skill files
  plugins/        extension interfaces, the registry and the optional LangGraph plugin
```

## Design decisions and tradeoffs

- **One core, two entry points.** The server and the Action turn GitHub payloads into the same small event type and call the same orchestrator. Every command works in both, and the core never sees a raw webhook payload.
- **Plain Octokit, not Probot.** `@octokit/app` and `@octokit/webhooks` do signature checks and installation auth with less code and fewer dependencies. Probot's extras (its own server, logging, config loading) weren't needed.
- **Our own agent loop.** It's about 100 lines and provider-neutral, so the same loop drives Claude and OpenAI-compatible models, enforces hard limits after every call, and traces each step. A framework would hide exactly the parts that matter here.
- **LangGraph for one loop, as an option.** `/autofix` has a cycle and several ways to end, which a graph shows well. A plain loop would work too, so LangGraph stays out of the core: it loads only when the plugin is on, and it decides what runs next, while the steps are the same code as `/review` and `/fix`. It keeps no checkpoints, because the pull request holds the state.
- **Full-file writes, not diffs.** `write_file` takes the whole new content. It costs more tokens than patch-style edits, but models rarely get it wrong and there's no patch format to fail on.
- **Exact-match command allowlist with no shell.** Less flexible than shell scripts, but there's nothing to inject into. If a repo needs a pipeline, it can add a script to `package.json` and allow that.
- **Plain push, never force.** A second `/approve` refuses if the branch exists, and `/fix` adds commits on top. Nobody's work on an IssueOrchestrator branch is ever overwritten.
- **Spec as a checkpoint.** Building starts from the spec a human approved, so expensive agent runs only happen after a cheap review step. Only specs posted by a bot count, so a planted comment can't steer the build. `/revise` posts a new comment instead of editing the old one, so the discussion stays readable.
- **A split is proposed in a comment, then created.** Creating issues notifies people and is tedious to undo, so a human sees the list first. The comment's visible text is the source: `/approve` reads it back, which makes it editable and needs no extra state.
- **`/approve all` makes one PR, not a stack.** Stacked PRs would need a review and a merge each, in the right order, which is the work this mode avoids. The parts stay separate commits, and each gets a fresh agent run, so one part's long history doesn't cost tokens in the next. The commits also record the progress, so a stopped run can continue.
- **Reviews read, they don't run.** A review gets the diff and a read-only checkout. It could catch more by running the tests, but a pull request can come from anyone, and your CI already runs them.
- **Local sandbox by default.** A temp clone on the host needs no setup and works in the Action, where the runner is already a throwaway VM. On a shared server it's weaker isolation, so there is a Docker sandbox to turn on.
- **The Docker sandbox isolates commands, not the whole app.** Git, the token and the file tools stay outside the container, so there's nothing in it to steal. The container is stopped whenever no command runs, so nothing in it can change files while the tools outside use them. That adds under a second to each command.
- **Cost estimates are approximate.** Costs come from a small built-in price table. Unknown models (most OpenAI-compatible ones) show tokens but no cost, and the cost limit can't apply to them, though the token limit still does.
- **No database.** All state lives on GitHub: labels, comments, branches, PRs and settings files. That keeps self-hosting to one container, and every settings change has an author, a diff and a revert button.
- **Settings are files in the repo, not a dashboard.** There's no site to run or trust, and changes go through your normal review. The cost is editing YAML by hand, so mistakes are reported in a comment instead of being ignored.
- **MCP credentials live in the workflow, bound to an address or a command.** The settings file is easier to change than a workflow, so it can name a server but never decide where a secret goes. Stdio servers are programs picked by the repo's settings, so they run only in the Action, on a throwaway runner, never on a shared server.

## Security

- **Who can trigger it:** only users with write or admin permission. Bots are ignored, which also prevents loops.
- **Webhooks:** every delivery's HMAC signature is checked before anything runs.
- **Permissions:** contents, issues and pull requests (write) and metadata (read). Nothing else.
- **Reviews:** pull request code is read, never run, and the reviewing agent has no built-in tool that writes, runs commands or reaches the network. Only MCP servers you list under `steps.review` can add one. Automatic reviews skip forks and bots, so opening a pull request from outside can't start a run.
- **Branches:** only pushes to `issueorchestrator/<n>`, never the default branch, never force-pushes, and only opens draft PRs.
- **Limits:** every run has hard limits on iterations, tokens and cost, and every command has a timeout that kills its whole process group.
- **File access:** the agent's tools can't leave the checkout (`..`, absolute paths and symlinks out are rejected) and can't read or write `.git`, `.env*`, `*.pem`, `*.key`, the `.orchestrator` folder or your `ignorePaths`. Those files are also never committed, even if a command creates them.
- **Secrets:** API keys and tokens never go into prompts, comments, traces or logs. Commands run with a clean environment that holds none of IssueOrchestrator's secrets. Only the operator can add variables to it, in the workflow or on the server, and IssueOrchestrator's own keys are refused. The git token is passed per command and never written into the checkout.
- **Prompt injection:** issue text, comments and code are marked as data in the prompts. The real protection is the design above: even a fully steered agent can only edit files in its checkout, run allowlisted commands, call the MCP tools you listed, and propose a draft PR that a human reviews. A steered review can only post a wrong comment, unless you gave it MCP tools, so don't treat a clean review as approval.
- **Provider keys:** a repo's settings can name a provider but not an address, so a settings change can't send a key anywhere else.
- **MCP servers:** none by default, and only the tools you list. Remote ones need HTTPS. Stdio ones run on the Action's runner with a clean environment, outside the checkout. A listed tool can receive repository content.
- **Known limit:** the built-in `local` sandbox runs allowlisted commands on the host with network access. For repos where untrusted people can change the test scripts, turn on the [Docker sandbox](#docker-sandbox). It has limits too: setup commands have network access, `/fix` runs them on the pull request's code, and containers share the host's kernel.

Found a vulnerability? Please open a private security advisory on this repo rather than a public issue.

## Development

```bash
pnpm install
pnpm lint && pnpm typecheck && pnpm test && pnpm build
pnpm format
```

The tests include an integration test that runs the real Octokit and Anthropic SDKs against a fake API server, and end-to-end build and fix flows against a real local git remote. No API keys are needed. The Docker sandbox's tests download a small image, and are skipped if Docker isn't running.

Releases are cut from the Actions tab (**Release** workflow, enter a version). It publishes the bundled Action under `vX.Y.Z` and `vX`, and the Docker image to `ghcr.io/mohofo7/issue-orchestrator`.

## License

[MIT](LICENSE)
