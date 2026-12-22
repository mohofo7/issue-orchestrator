import { mkdir, mkdtemp, readFile, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { builtinTools, safePath, type ToolContext, ToolError } from "../src/agent/tools.js";
import { makeIgnoreMatcher } from "../src/core/repo-context.js";
import { runProcess } from "../src/sandbox/exec.js";
import { sandboxEnv } from "../src/sandbox/local.js";

const tool = (name: string) => builtinTools.find((t) => t.name === name)!;
let ctx: ToolContext;
let dir: string;

beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "issueorchestrator-test-"));
  dir = join(root, "repo");
  await mkdir(join(dir, "src"), { recursive: true });
  await mkdir(join(dir, "node_modules/lib"), { recursive: true });
  await writeFile(join(dir, "src/app.ts"), "export const answer = 42;\n// TODO: greet\n");
  await writeFile(join(dir, "README.md"), "# Demo\n");
  await writeFile(join(dir, ".env"), "SECRET=1");
  await writeFile(join(dir, "node_modules/lib/index.js"), "TODO in vendored code");
  await writeFile(join(root, "outside.txt"), "outside");
  await symlink(join(root, "outside.txt"), join(dir, "escape.txt"));
  ctx = {
    workspace: {
      dir,
      exec: (argv, o) => runProcess(argv, dir, { timeoutMs: o.timeoutMs, env: sandboxEnv(root) }),
      dispose: async () => {},
    },
    isIgnored: makeIgnoreMatcher([]),
    allowedCommands: ["git --version"],
    commandTimeoutMs: 10_000,
  };
});

describe("safePath", () => {
  it("allows normal paths and blocks escapes, secrets and symlinks out", async () => {
    await expect(safePath(ctx, "src/app.ts")).resolves.toMatchObject({ rel: "src/app.ts" });
    await expect(safePath(ctx, "src/new/file.ts")).resolves.toMatchObject({ rel: "src/new/file.ts" });
    for (const bad of ["../outside.txt", "/etc/passwd", ".env", ".git/config", "escape.txt", "."]) {
      await expect(safePath(ctx, bad), bad).rejects.toBeInstanceOf(ToolError);
    }
  });
});

describe("agent tools", () => {
  it("reads and writes files", async () => {
    expect(await tool("read_file").run({ path: "src/app.ts" }, ctx)).toContain("answer = 42");
    await tool("write_file").run({ path: "src/greet/hello.ts", content: "hi" }, ctx);
    expect(await readFile(join(dir, "src/greet/hello.ts"), "utf8")).toBe("hi");
    await expect(tool("read_file").run({ path: "missing.ts" }, ctx)).rejects.toThrow(/does not exist/);
    await expect(tool("write_file").run({ path: ".env", content: "x" }, ctx)).rejects.toThrow(/off-limits/);
  });

  it("lists and searches files, skipping ignored ones", async () => {
    const list = await tool("list_files").run({}, ctx);
    // Symlinks are skipped, as are .env and node_modules.
    expect(list.split("\n")).toEqual(["README.md", "src/app.ts"]);
    expect(await tool("list_files").run({ path: "src" }, ctx)).toBe("src/app.ts");
    expect(await tool("search").run({ query: "todo" }, ctx)).toBe("src/app.ts:2: // TODO: greet");
  });

  it("runs only allowed commands", async () => {
    expect(await tool("run_command").run({ command: "git --version" }, ctx)).toMatch(/exit code 0[\s\S]*git version/);
    await expect(tool("run_command").run({ command: "cat .env" }, ctx)).rejects.toThrow(/not allowed.*git --version/);
  });

  it("kills commands that run too long", async () => {
    const result = await runProcess(["sleep", "5"], dir, { timeoutMs: 200, env: sandboxEnv(dir) });
    expect(result.timedOut).toBe(true);
  });

  it("does not pass the server's env to commands", async () => {
    process.env.ISSUEORCHESTRATOR_TEST_SECRET = "leak";
    const result = await runProcess(["env"], dir, { timeoutMs: 5000, env: sandboxEnv(dir) });
    delete process.env.ISSUEORCHESTRATOR_TEST_SECRET;
    expect(result.stdout).not.toContain("leak");
  });
});
