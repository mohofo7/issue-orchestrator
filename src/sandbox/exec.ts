import { spawn } from "node:child_process";
import type { ExecResult } from "../plugins/types.js";

const MAX_OUTPUT_CHARS = 200_000;

/**
 * Runs argv[0] with argv[1..] in `cwd`, with no shell, a hard timeout, and only
 * the env vars passed in (the server's own env, with its secrets, is not inherited).
 */
export function runProcess(
  argv: string[],
  cwd: string,
  options: { timeoutMs: number; env: Record<string, string> },
): Promise<ExecResult> {
  const [file, ...args] = argv;
  if (!file) return Promise.resolve({ exitCode: 1, stdout: "", stderr: "empty command", timedOut: false });

  return new Promise((resolve) => {
    const child = spawn(file, args, { cwd, env: options.env, stdio: ["ignore", "pipe", "pipe"], detached: true });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    const append = (current: string, chunk: Buffer) =>
      current.length >= MAX_OUTPUT_CHARS ? current : current + chunk.toString("utf8");
    child.stdout.on("data", (c: Buffer) => (stdout = append(stdout, c)));
    child.stderr.on("data", (c: Buffer) => (stderr = append(stderr, c)));

    const timer = setTimeout(() => {
      timedOut = true;
      // Kill the whole process group, so test runners can't leave children behind.
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, options.timeoutMs);

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ exitCode: 127, stdout, stderr: `${stderr}${err.message}`, timedOut });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ exitCode: code ?? 1, stdout, stderr, timedOut });
    });
  });
}
