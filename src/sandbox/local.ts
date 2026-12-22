import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Sandbox, SandboxOptions, Workspace } from "../plugins/types.js";
import { runProcess } from "./exec.js";

/** Builds a git -c flag that authenticates one command without saving the token anywhere. */
export function gitAuthArgs(token: string): string[] {
  const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
  return ["-c", `http.extraHeader=Authorization: Basic ${basic}`];
}

/** A clean env: enough to run git and common toolchains, and no secrets. */
export function sandboxEnv(home: string, extra: Record<string, string> = {}): Record<string, string> {
  return {
    PATH: process.env.PATH ?? "/usr/local/bin:/usr/bin:/bin",
    HOME: home,
    LANG: "C.UTF-8",
    CI: "true",
    GIT_TERMINAL_PROMPT: "0",
    ...extra,
  };
}

/**
 * Clones into a fresh temp dir on this machine. Simple and dependency-free, but
 * commands share the host's network and OS. For stronger isolation, use a
 * container-based sandbox plugin.
 */
export const localSandbox: Sandbox = {
  name: "local",
  async createWorkspace({ cloneUrl, token, ref }: SandboxOptions): Promise<Workspace> {
    const root = await mkdtemp(join(tmpdir(), "issueorchestrator-"));
    const dir = join(root, "repo");
    const home = join(root, "home");
    const env = sandboxEnv(home);
    await runProcess(["mkdir", "-p", home], root, { timeoutMs: 10_000, env });

    const clone = await runProcess(
      ["git", ...gitAuthArgs(token), "clone", "--depth", "50", "--branch", ref, cloneUrl, dir],
      root,
      { timeoutMs: 120_000, env },
    );
    if (clone.exitCode !== 0) {
      await rm(root, { recursive: true, force: true });
      throw new Error(`git clone failed: ${clone.stderr.replaceAll(token, "***").slice(0, 500)}`);
    }

    return {
      dir,
      exec: (argv, options) => runProcess(argv, dir, { timeoutMs: options.timeoutMs, env: { ...env, ...options.env } }),
      dispose: () => rm(root, { recursive: true, force: true }),
    };
  },
};
