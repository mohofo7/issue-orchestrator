import { lstat, mkdir, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { z } from "zod";
import type { ToolSpec, Workspace } from "../plugins/types.js";

export interface ToolContext {
  workspace: Workspace;
  isIgnored: (path: string) => boolean;
  allowedCommands: string[];
  commandTimeoutMs: number;
  /** Added to the clean env of allowed commands. */
  commandEnv?: Record<string, string>;
}

export interface AgentTool<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  schema: S;
  /** JSON Schema to show the model instead of one made from `schema`, for tools defined elsewhere (MCP). */
  inputSchema?: Record<string, unknown>;
  run(input: z.infer<S>, ctx: ToolContext): Promise<string>;
}

/** Thrown for problems the model can fix; the message goes back to it as a tool error. */
export class ToolError extends Error {}

const MAX_READ_CHARS = 100_000;
const MAX_LIST_ENTRIES = 2000;
const MAX_SEARCH_MATCHES = 100;
const MAX_COMMAND_OUTPUT = 8000;

/**
 * Resolves a model-supplied path inside the workspace. Rejects absolute paths,
 * `..` escapes, symlinks that point outside, and ignored files such as .env.
 */
export async function safePath(ctx: ToolContext, path: string): Promise<{ abs: string; rel: string }> {
  const root = ctx.workspace.dir;
  const abs = resolve(root, path);
  const rel = relative(root, abs);
  if (rel === "" || rel.startsWith("..") || resolve(root, rel) !== abs) {
    throw new ToolError(`Path "${path}" is outside the repository.`);
  }
  if (ctx.isIgnored(rel.split(sep).join("/"))) throw new ToolError(`Path "${path}" is off-limits.`);

  // Follow symlinks on the nearest existing ancestor and make sure we're still inside.
  const realRoot = await realpath(root);
  let probe = abs;
  for (;;) {
    try {
      const real = await realpath(probe);
      if (real !== realRoot && !real.startsWith(realRoot + sep)) {
        throw new ToolError(`Path "${path}" points outside the repository.`);
      }
      break;
    } catch (err) {
      if (err instanceof ToolError) throw err;
      probe = dirname(probe);
    }
  }
  return { abs, rel: rel.split(sep).join("/") };
}

async function walk(ctx: ToolContext, start: string, limit: number): Promise<string[]> {
  const root = ctx.workspace.dir;
  const out: string[] = [];
  const queue = [start];
  while (queue.length && out.length < limit) {
    const dir = queue.shift()!;
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const rel = relative(root, resolve(dir, entry.name)).split(sep).join("/");
      if (entry.isDirectory()) {
        // Directory patterns like "node_modules/**" match the files inside, so probe with a child path.
        if (!ctx.isIgnored(`${rel}/.probe`)) queue.push(resolve(dir, entry.name));
        continue;
      }
      if (ctx.isIgnored(rel)) continue;
      if (entry.isFile()) out.push(rel);
      if (out.length >= limit) break;
    }
  }
  return out.sort();
}

const readFileTool: AgentTool<z.ZodObject<{ path: z.ZodString }>> = {
  name: "read_file",
  description: "Read a text file from the repository. Paths are relative to the repo root.",
  schema: z.object({ path: z.string().min(1) }),
  async run({ path }, ctx) {
    const { abs } = await safePath(ctx, path);
    const text = await readFile(abs, "utf8").catch(() => {
      throw new ToolError(`File "${path}" does not exist.`);
    });
    return text.length > MAX_READ_CHARS ? `${text.slice(0, MAX_READ_CHARS)}\n…(truncated)` : text;
  },
};

const writeFileTool: AgentTool<z.ZodObject<{ path: z.ZodString; content: z.ZodString }>> = {
  name: "write_file",
  description: "Create or overwrite a file with the full new content. Parent folders are created as needed.",
  schema: z.object({ path: z.string().min(1), content: z.string() }),
  async run({ path, content }, ctx) {
    const { abs, rel } = await safePath(ctx, path);
    const existing = await lstat(abs).catch(() => null);
    if (existing && !existing.isFile()) throw new ToolError(`"${path}" is not a regular file.`);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content, "utf8");
    return `Wrote ${content.length} characters to ${rel}.`;
  },
};

const listFilesTool: AgentTool<z.ZodObject<{ path: z.ZodOptional<z.ZodString> }>> = {
  name: "list_files",
  description: "List files in the repository, or under a folder. Returns relative paths.",
  schema: z.object({ path: z.string().optional() }),
  async run({ path }, ctx) {
    const start = path ? (await safePath(ctx, path)).abs : ctx.workspace.dir;
    const files = await walk(ctx, start, MAX_LIST_ENTRIES).catch(() => {
      throw new ToolError(`Folder "${path}" does not exist.`);
    });
    const suffix = files.length >= MAX_LIST_ENTRIES ? `\n…(stopped at ${MAX_LIST_ENTRIES} files)` : "";
    return files.length ? files.join("\n") + suffix : "(no files)";
  },
};

const searchTool: AgentTool<z.ZodObject<{ query: z.ZodString; path: z.ZodOptional<z.ZodString> }>> = {
  name: "search",
  description: "Case-insensitive text search across repository files. Returns path:line: text for each match.",
  schema: z.object({ query: z.string().min(1), path: z.string().optional() }),
  async run({ query, path }, ctx) {
    const start = path ? (await safePath(ctx, path)).abs : ctx.workspace.dir;
    const needle = query.toLowerCase();
    const matches: string[] = [];
    for (const rel of await walk(ctx, start, 20_000)) {
      const text = await readFile(resolve(ctx.workspace.dir, rel), "utf8").catch(() => "");
      if (text.length > 1_000_000 || text.includes("\u0000")) continue;
      const lines = text.split("\n");
      for (let i = 0; i < lines.length && matches.length < MAX_SEARCH_MATCHES; i++) {
        if (lines[i]!.toLowerCase().includes(needle))
          matches.push(`${rel}:${i + 1}: ${lines[i]!.trim().slice(0, 200)}`);
      }
      if (matches.length >= MAX_SEARCH_MATCHES) break;
    }
    return matches.length ? matches.join("\n") : "No matches.";
  },
};

const runCommandTool: AgentTool<z.ZodObject<{ command: z.ZodString }>> = {
  name: "run_command",
  description:
    "Run one of the repository's allowed commands (for example tests or lint) and get the exit code and output. " +
    "Only exact matches of the allowed list work.",
  schema: z.object({ command: z.string().min(1) }),
  async run({ command }, ctx) {
    if (!ctx.allowedCommands.includes(command.trim())) {
      const allowed = ctx.allowedCommands.length ? ctx.allowedCommands.join(", ") : "none";
      throw new ToolError(`"${command}" is not allowed. Allowed commands: ${allowed}.`);
    }
    return formatExec(command, await runRepoCommand(ctx, command));
  },
};

/** Runs a command from the repo's config. The caller checks that it is one. */
export function runRepoCommand(ctx: ToolContext, command: string, repoCommand: "setup" | "agent" = "agent") {
  return ctx.workspace.exec(command.trim().split(/\s+/), {
    timeoutMs: ctx.commandTimeoutMs,
    env: ctx.commandEnv,
    repoCommand,
  });
}

export function formatExec(
  command: string,
  result: { exitCode: number; stdout: string; stderr: string; timedOut: boolean },
  maxOutput = MAX_COMMAND_OUTPUT,
): string {
  const output = `${result.stdout}${result.stderr ? `\n${result.stderr}` : ""}`.trim();
  const tail = output.length > maxOutput ? `…${output.slice(-maxOutput)}` : output;
  const status = result.timedOut ? "timed out" : `exit code ${result.exitCode}`;
  return `$ ${command}\n(${status})\n${tail}`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const builtinTools: AgentTool<any>[] = [readFileTool, writeFileTool, listFilesTool, searchTool, runCommandTool];

/** The tools a step may use. `names` can only narrow what `available` holds. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function pickTools(available: AgentTool<any>[], names?: string[]): AgentTool<any>[] {
  if (!names) return available;
  const missing = names.filter((name) => !available.some((t) => t.name === name));
  if (missing.length) {
    const known = available.map((t) => t.name).join(", ");
    throw new Error(`The config lists tools that don't exist: ${missing.join(", ")}. Available: ${known}.`);
  }
  return available.filter((t) => names.includes(t.name));
}

export function toToolSpec(tool: AgentTool): ToolSpec {
  const inputSchema = { ...(tool.inputSchema ?? z.toJSONSchema(tool.schema)) } as Record<string, unknown>;
  delete inputSchema.$schema; // providers want a plain object schema
  return { name: tool.name, description: tool.description, inputSchema };
}
