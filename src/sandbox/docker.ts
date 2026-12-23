import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { Sandbox, SandboxSettings } from "../plugins/types.js";
import { runProcess } from "./exec.js";
import { localSandbox, sandboxEnv } from "./local.js";

/** The full image, not slim: installs often need git, Python or a compiler. */
const DEFAULT_IMAGE = "node:22";
/** Long, because the first run downloads the image. */
const CREATE_TIMEOUT_MS = 600_000;

const processEnv = process.env as Record<string, string>;

/** The Docker client gets our own env, for DOCKER_HOST and logins. A container sees only what `--env` names. */
async function docker(args: string[], timeoutMs = 60_000): Promise<string> {
  const result = await runProcess(["docker", ...args], "/", { timeoutMs, env: processEnv });
  if (result.exitCode === 0) return result.stdout.trim();
  const reason = result.timedOut ? `"docker ${args[0]}" timed out.` : result.stderr.trim().slice(-500);
  const hint = reason.includes("bind source path does not exist")
    ? "\nIf IssueOrchestrator itself runs in a container, share its temp folder with the host. See the README."
    : "";
  throw new Error(`The Docker sandbox failed: ${reason}${hint}`);
}

/**
 * Submodules are never checked out here, so tell git to skip them. Otherwise `git add` looks inside
 * them, and a repository that a command planted there could make git run programs on the host.
 */
async function skipSubmodules(dir: string): Promise<void> {
  const git = (...args: string[]) =>
    promisify(execFile)("git", args, { cwd: dir, env: sandboxEnv(dir), maxBuffer: 2 ** 30 });
  const { stdout } = await git("ls-files", "--stage", "-z");
  // Mode 160000 is a submodule: "160000 <sha> 0<tab><path>".
  const entries = stdout.split("\0").filter((entry) => entry.startsWith("160000 "));
  const submodules = entries.map((entry) => entry.slice(entry.indexOf("\t") + 1));
  if (submodules.length) await git("update-index", "--skip-worktree", "--", ...submodules);
}

/** Starts out stopped, and with network access. */
function createContainer(dir: string, image: string): Promise<string> {
  const env = { HOME: "/tmp", LANG: "C.UTF-8", CI: "true", GIT_TERMINAL_PROMPT: "0" };
  return docker(
    [
      "create",
      "--quiet",
      "--init",
      "--network=bridge",
      "--cap-drop=ALL",
      "--security-opt=no-new-privileges",
      "--pids-limit=2048",
      // Our own user, so both sides can change and delete the files.
      ...(process.getuid && process.getgid ? [`--user=${process.getuid()}:${process.getgid()}`] : []),
      `--mount=type=bind,src=${dir},dst=/workspace`,
      // Our git runs on the host and obeys this folder's config and hooks, so commands must not write them.
      `--mount=type=bind,src=${dir}/.git,dst=/workspace/.git,readonly`,
      "--workdir=/workspace",
      ...Object.entries(env).map(([name, value]) => `--env=${name}=${value}`),
      "--entrypoint=tail",
      image,
      "-f",
      "/dev/null",
    ],
    CREATE_TIMEOUT_MS,
  );
}

/**
 * Runs the repo's commands in a container, one per run. Setup commands have network access, and it
 * is gone for good before the agent's first command. Our own git and file tools stay on the host.
 */
export const createDockerSandbox = ({ image = DEFAULT_IMAGE }: SandboxSettings = {}): Sandbox => ({
  name: "docker",
  async createWorkspace(options) {
    const local = await localSandbox.createWorkspace(options);
    let container: string | undefined;
    let online = true;
    const dispose = async () => {
      try {
        if (container) await docker(["rm", "--force", "--volumes", container]);
      } finally {
        await local.dispose();
      }
    };

    if (!options.noCommands) {
      try {
        await skipSubmodules(local.dir);
        container = await createContainer(local.dir, image);
      } catch (error) {
        await dispose();
        throw error;
      }
    }

    return {
      dir: local.dir,
      dispose,
      async exec(argv, { timeoutMs, env = {}, repoCommand }) {
        if (!repoCommand) return local.exec(argv, { timeoutMs, env });
        if (!container) throw new Error("This workspace was created without commands.");
        if (repoCommand === "agent" && online) {
          await docker(["network", "disconnect", "bridge", container]);
          online = false;
        }
        await docker(["start", container]);
        try {
          // Only the names go on the command line. The client reads the values from its env.
          const names = Object.keys(env).map((name) => `--env=${name}`);
          return await runProcess(["docker", "exec", ...names, container, ...argv], "/", {
            timeoutMs,
            env: { ...processEnv, ...env },
          });
        } finally {
          // Ends everything the command left running, so nothing can change files while the host's tools use them.
          await docker(["stop", "-t", "0", container]);
        }
      },
    };
  },
});
