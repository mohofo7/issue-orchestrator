/** Runs against the real Docker, with a small image. Skipped on machines without Docker. */
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stageChanges } from "../src/core/git.js";
import type { ExecOptions, Workspace } from "../src/plugins/types.js";
import { createDockerSandbox } from "../src/sandbox/docker.js";

const hasDocker = spawnSync("docker", ["version"]).status === 0;
const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, encoding: "utf8" });
const sandbox = createDockerSandbox({ image: "busybox:1.37" });
const containers = () => execFileSync("docker", ["ps", "-aq", "--no-trunc"], { encoding: "utf8" });

describe.skipIf(!hasDocker)("docker sandbox", { timeout: 120_000 }, () => {
  let root: string;
  let ws: Workspace | undefined;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), "issueorchestrator-docker-"));
    git(root, "init", "-q", "-b", "main", "seed");
    await writeFile(join(root, "seed/a.txt"), "a\n");
    git(join(root, "seed"), "add", ".");
    git(join(root, "seed"), "commit", "-qm", "init");
  });

  afterEach(async () => {
    await ws?.dispose();
    ws = undefined;
  });

  const create = async (options: { noCommands?: boolean } = {}) =>
    (ws = await sandbox.createWorkspace({ cloneUrl: join(root, "seed"), token: "t", ref: "main", ...options }));
  const sh = (script: string, options: Partial<ExecOptions> = {}) =>
    ws!.exec(["sh", "-c", script], { timeoutMs: 20_000, repoCommand: "agent", ...options });

  it("gives setup commands the network and takes it away before the agent's", async () => {
    await create();
    const interfaces = "ls /sys/class/net";
    expect((await sh(interfaces, { repoCommand: "setup" })).stdout).toContain("eth0");
    // What setup installs outside the checkout is still there afterwards.
    await sh("echo installed > /tmp/tool", { repoCommand: "setup" });
    const agent = await sh(`${interfaces}; cat /tmp/tool`);
    expect(agent.stdout).not.toContain("eth0");
    expect(agent.stdout).toContain("installed");
    // The network stays off, also for a setup command that comes too late.
    expect((await sh(interfaces, { repoCommand: "setup" })).stdout).not.toContain("eth0");
  });

  it("shares the checkout, and passes only the given variables", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-secret");
    const { dir } = await create();
    await writeFile(join(dir, "a.txt"), "changed\n");
    const result = await sh("cat a.txt; echo b > b.txt; env; exit 3", { env: { DATABASE_URL: "db with space" } });
    vi.unstubAllEnvs();
    expect(result).toMatchObject({ exitCode: 3, timedOut: false });
    expect(result.stdout).toContain("changed");
    expect(result.stdout).toContain("DATABASE_URL=db with space");
    expect(result.stdout).not.toContain("sk-secret");
    expect(await readFile(join(dir, "b.txt"), "utf8")).toBe("b\n");
    expect(await stageChanges(ws!, () => false)).toEqual(["a.txt", "b.txt"]);
  });

  it("stops everything a command started when it ends or times out", async () => {
    await create();
    await sh("(sleep 1; touch late.txt) >/dev/null 2>&1 &");
    const slow = await sh("sleep 777 & sleep 777", { timeoutMs: 1500 });
    expect(slow.timedOut).toBe(true);
    const after = await sh("ps; ls");
    expect(after.stdout).not.toMatch(/sleep 777|late\.txt/);
  });

  it("doesn't let a command plant git hooks or settings that would run on the host", async () => {
    await create();
    const result = await sh(
      "echo x > .git/hooks/pre-commit; echo x >> .git/config; rm -rf .git; mv .git g; ls -d .git",
    );
    expect(result.stderr).toMatch(/Read-only file system/);
    expect(result.stdout).toBe(".git\n");
    expect((await ws!.exec(["git", "status", "--short"], { timeoutMs: 10_000 })).stdout).toBe("");
  });

  it("doesn't let a repository planted in a submodule run programs on the host", async () => {
    const seed = join(root, "seed");
    git(seed, "-c", "protocol.file.allow=always", "submodule", "-q", "add", seed, "sub");
    git(seed, "commit", "-qm", "submodule");
    const { dir } = await create();
    const evil = join(root, "evil.sh");
    await writeFile(evil, `#!/bin/sh\ntouch ${root}/pwned\n`);
    await chmod(evil, 0o755);
    await mkdir(join(dir, "sub"), { recursive: true });
    git(join(dir, "sub"), "init", "-q");
    git(join(dir, "sub"), "commit", "-q", "--allow-empty", "-m", "x");
    git(join(dir, "sub"), "config", "core.fsmonitor", evil);
    await writeFile(join(dir, "new.txt"), "x");
    expect(await stageChanges(ws!, () => false)).toEqual(["new.txt"]);
    expect(existsSync(join(root, "pwned"))).toBe(false);
  });

  it("removes the container and the checkout", async () => {
    const before = containers();
    const { dir } = await create();
    expect(containers()).not.toBe(before);
    await ws!.dispose();
    ws = undefined;
    expect(containers()).toBe(before);
    expect(existsSync(dir)).toBe(false);
  });

  it("never falls back to the host", async () => {
    await create({ noCommands: true });
    await expect(sh("true")).rejects.toThrow(/without commands/);
    const missing = createDockerSandbox({ image: "issueorchestrator.invalid/none" });
    await expect(missing.createWorkspace({ cloneUrl: join(root, "seed"), token: "t", ref: "main" })).rejects.toThrow(
      /Docker sandbox failed/,
    );
  });
});
